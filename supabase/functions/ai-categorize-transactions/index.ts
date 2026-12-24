import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callAIWithFallbackStreaming } from "../_shared/ai-caller.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { runCategorization } from "../_shared/accounting/aiRun.ts";

// Proposes a treatment for each open bank line. It posts nothing.
// Design: docs/accounting/packages/10-ai.md

const BATCH_SIZE = 100;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'No authorization header' }, 401);

    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return json({ error: 'Unauthorized' }, 401);

    const { restaurantId } = await req.json();
    if (!restaurantId) return json({ error: 'Restaurant ID is required' }, 400);

    // The user client asks, so this checks the caller and not the service role.
    const { data: allowed, error: accessError } = await userClient.rpc('user_has_capability', {
      p_restaurant_id: restaurantId,
      p_capability: 'edit:transactions',
    });
    if (accessError || allowed !== true) return json({ error: 'Access denied' }, 403);

    const openRouterApiKey = Deno.env.get('OPENROUTER_API_KEY');
    if (!openRouterApiKey) {
      console.error('OpenRouter API key not found');
      return json({ error: 'AI service not configured. Please add your OpenRouter API key.' }, 500);
    }

    // Only the service role can read the context and save a proposal.
    const serviceClient = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const result = await runCategorization({
      loadContext: async () => {
        const { data, error } = await serviceClient.rpc('get_ai_categorization_context', {
          p_restaurant_id: restaurantId,
          p_limit: BATCH_SIZE,
        });
        if (error) throw error;
        return data;
      },
      // This function checks the membership of the caller, so the user client calls it.
      loadOpenItems: async () => {
        const { data: matches, error } = await userClient.rpc('suggest_pending_outflow_matches', { p_restaurant_id: restaurantId });
        if (error) throw error;
        const same = matches.filter((match: { amount_delta: number }) => Math.abs(match.amount_delta) < 0.005);
        if (same.length === 0) return [];
        const ids = [...new Set(same.map((match: { pending_outflow_id: string }) => match.pending_outflow_id))].slice(0, 200);
        const { data: expenses, error: expenseError } = await userClient
          .from('pending_outflows').select('id, vendor_name, issue_date, amount').eq('restaurant_id', restaurantId)
          .not('category_id', 'is', null).in('id', ids);
        if (expenseError) throw expenseError;
        const byId = new Map(expenses.map((expense) => [expense.id, expense]));
        return same.flatMap((match: { pending_outflow_id: string; bank_transaction_id: string; amount_delta: number; match_score: number }) => {
          const expense = byId.get(match.pending_outflow_id);
          return expense ? [{
            lineId: match.bank_transaction_id, id: expense.id, name: expense.vendor_name, date: expense.issue_date,
            amount: Number(expense.amount), amountDifference: Number(match.amount_delta), score: match.match_score,
          }] : [];
        });
      },
      callModel: (body) =>
        callAIWithFallbackStreaming<unknown>(body, openRouterApiKey, 'ai-categorize-transactions', restaurantId),
      saveProposals: async (rows, model) => {
        const { data, error } = await serviceClient.rpc('save_bank_proposals', {
          p_restaurant_id: restaurantId,
          p_proposals: rows,
          p_model: model,
        });
        if (error) throw error;
        return data;
      },
    });

    if (result.total === 0) {
      return json({
        success: true,
        message: 'No transactions need a suggestion. Each one has a category or a suggestion to review.',
        categorized: 0,
      });
    }
    if (result.modelFailed && result.saved === 0) {
      return json({ error: 'AI categorization is not available now. Try again later.' }, 503);
    }

    const hasMore = result.total === BATCH_SIZE || result.saved < result.total;
    const parts = [`${result.saved} transactions are ready for your review.`];
    if (result.needsPerson > 0) parts.push(`${result.needsPerson} of them need your choice.`);
    if (hasMore) parts.push('More transactions wait. Click again to continue.');
    return json({
      success: true,
      message: parts.join(' '),
      categorized: result.saved,
      total: result.total,
      hasMore,
    });
  } catch (error: unknown) {
    console.error('Error:', error);
    return json({ error: 'The suggestions failed. Try again.' }, 500);
  }
});
