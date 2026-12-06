import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
import {
  buildRelinkSessionParams,
  isRelinkOptionsRejected,
  resolveSessionMode,
  type BaseSessionParams,
} from "../_shared/bankRelinkSession.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    console.log("[FC-SESSION] Starting Financial Connections session creation");

    // Initialize Supabase client for auth
    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      { auth: { persistSession: false } }
    );

    // Authenticate user
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      throw new Error("No authorization header provided");
    }

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser(token);
    
    if (authError || !user) {
      throw new Error("User not authenticated");
    }

    console.log("[FC-SESSION] User authenticated:", user.id);

    // Get request body. `connectedBankId` is optional (design §4.5) — when
    // present it requests a relink of that specific bank rather than a
    // brand-new link.
    const { restaurantId, connectedBankId } = await req.json();

    if (!restaurantId) {
      throw new Error("Restaurant ID is required");
    }

    console.log("[FC-SESSION] Creating session for restaurant:", restaurantId);

    // Use service role to verify access (bypass RLS)
    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    // Verify user has access to restaurant
    const { data: userRestaurant, error: accessError } = await supabaseAdmin
      .from("user_restaurants")
      .select("role")
      .eq("restaurant_id", restaurantId)
      .eq("user_id", user.id)
      .maybeSingle();

    console.log("[FC-SESSION] Access check result:", { userRestaurant, accessError });

    if (accessError) {
      console.error("[FC-SESSION] Database error checking access:", accessError);
      throw new Error(`Database error: ${accessError.message}`);
    }

    if (!userRestaurant) {
      console.error("[FC-SESSION] No user_restaurant record found for user:", user.id, "restaurant:", restaurantId);
      throw new Error("User does not have access to this restaurant. Please make sure you are the owner or manager.");
    }

    if (!["owner", "manager"].includes(userRestaurant.role)) {
      throw new Error(`Insufficient permissions. Your role is '${userRestaurant.role}', but 'owner' or 'manager' is required.`);
    }

    // Initialize Stripe
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) {
      throw new Error("Stripe secret key not configured");
    }

    const stripe = new Stripe(stripeKey, { 
      apiVersion: "2025-08-27.basil"
    });

    // Get or create Stripe customer for this restaurant
    console.log("[FC-SESSION] Getting or creating Stripe customer for restaurant");
    
    let stripeCustomerId: string;
    
    // Check if restaurant already has a Stripe customer ID stored
    const { data: restaurant } = await supabaseAdmin
      .from("restaurants")
      .select("stripe_customer_id")
      .eq("id", restaurantId)
      .single();
    
    if (restaurant?.stripe_customer_id) {
      const existingStripeCustomerId = restaurant.stripe_customer_id;
      console.log("[FC-SESSION] Found existing Stripe customer ID in database:", existingStripeCustomerId);
      
      try {
        // Fetch the Stripe customer to verify ownership
        const existingCustomer = await stripe.customers.retrieve(existingStripeCustomerId);
        
        if (existingCustomer.deleted) {
          console.log("[FC-SESSION] Stripe customer was deleted, creating new customer");
          // Customer was deleted in Stripe, create a new one
          const newCustomer = await stripe.customers.create({
            metadata: { restaurant_id: restaurantId },
          });
          stripeCustomerId = newCustomer.id;
          
          // Update database with new customer ID
          await supabaseAdmin
            .from("restaurants")
            .update({ stripe_customer_id: stripeCustomerId })
            .eq("id", restaurantId);
          
          console.log("[FC-SESSION] Created new Stripe customer after deletion:", stripeCustomerId);
        } else {
          // Check if this customer belongs to this restaurant
          const existingRestaurantId = existingCustomer.metadata?.restaurant_id;
          
          if (existingRestaurantId === restaurantId) {
            // Customer already belongs to this restaurant - safe to use
            stripeCustomerId = existingStripeCustomerId;
            console.log("[FC-SESSION] ✓ Verified: Stripe customer belongs to this restaurant:", stripeCustomerId);
          } else if (!existingRestaurantId) {
            // Customer exists but has no restaurant_id metadata - claim it for this restaurant
            await stripe.customers.update(existingStripeCustomerId, {
              metadata: { restaurant_id: restaurantId },
            });
            stripeCustomerId = existingStripeCustomerId;
            console.log("[FC-SESSION] ✓ Claimed: Updated Stripe customer metadata for restaurant:", restaurantId);
          } else {
            // CONFLICT: Customer belongs to a different restaurant
            // This is a multi-tenant isolation breach - create a new customer
            console.warn("[FC-SESSION] ⚠️ CONFLICT: Stripe customer belongs to different restaurant:", {
              existingCustomerId: existingStripeCustomerId,
              existingRestaurantId,
              currentRestaurantId: restaurantId,
            });
            
            // Create a new Stripe customer for this restaurant
            const newCustomer = await stripe.customers.create({
              metadata: { restaurant_id: restaurantId },
            });
            stripeCustomerId = newCustomer.id;
            
            // Update database to point to the new customer
            await supabaseAdmin
              .from("restaurants")
              .update({ stripe_customer_id: stripeCustomerId })
              .eq("id", restaurantId);
            
            console.log("[FC-SESSION] ✓ Created new Stripe customer to prevent tenant conflict:", stripeCustomerId);
          }
        }
      } catch (error: unknown) {
        console.error("[FC-SESSION] Error verifying Stripe customer:", error);
        
        // If customer doesn't exist in Stripe (404), create a new one
        if (error && typeof error === 'object' && 'statusCode' in error && (error as { statusCode?: number }).statusCode === 404) {
          console.log("[FC-SESSION] Stripe customer not found, creating new customer");
          const newCustomer = await stripe.customers.create({
            metadata: { restaurant_id: restaurantId },
          });
          stripeCustomerId = newCustomer.id;
          
          // Update database with new customer ID
          await supabaseAdmin
            .from("restaurants")
            .update({ stripe_customer_id: stripeCustomerId })
            .eq("id", restaurantId);
          
          console.log("[FC-SESSION] Created new Stripe customer after 404:", stripeCustomerId);
        } else {
          throw error;
        }
      }
    } else {
      // Create new Stripe customer
      const customer = await stripe.customers.create({
        metadata: {
          restaurant_id: restaurantId,
        },
      });
      
      stripeCustomerId = customer.id;
      console.log("[FC-SESSION] Created new Stripe customer:", stripeCustomerId);
      
      // Store the Stripe customer ID in the restaurant record
      await supabaseAdmin
        .from("restaurants")
        .update({ stripe_customer_id: stripeCustomerId })
        .eq("id", restaurantId);
    }

    // Create Financial Connections session
    const origin = req.headers.get("origin") || "http://localhost:3000";

    const baseSessionParams: BaseSessionParams = {
      account_holder: {
        type: "customer",
        customer: stripeCustomerId,
      },
      permissions: ["payment_method", "balances", "transactions"],
      filters: {
        countries: ["US"],
      },
      return_url: `${origin}/banking?restaurant_id=${restaurantId}`,
    };

    let session;
    let relinkSucceeded = false;
    const attemptedRelink = Boolean(connectedBankId);

    if (connectedBankId) {
      // Scope the bank lookup to the already-authorised restaurantId — no
      // widening of the owner/manager gate above (design §4.5).
      const { data: bank, error: bankLookupError } = await supabaseAdmin
        .from("connected_banks")
        .select("stripe_financial_account_id")
        .eq("id", connectedBankId)
        .eq("restaurant_id", restaurantId)
        .maybeSingle();

      if (bankLookupError) {
        console.error("[FC-SESSION] Database error looking up bank for relink:", bankLookupError);
        throw new Error(`Database error looking up bank: ${bankLookupError.message}`);
      }

      if (!bank?.stripe_financial_account_id) {
        throw new Error("Bank not found for this restaurant");
      }

      try {
        // `relink_options` is not (yet) part of the official Stripe SDK's
        // `SessionCreateParams` type — it's a private-beta field the SDK
        // doesn't know about — so the merged params need an `unknown`
        // round-trip rather than a structural cast.
        const relinkParams = buildRelinkSessionParams(
          baseSessionParams,
          bank.stripe_financial_account_id
        ) as unknown as Stripe.FinancialConnections.SessionCreateParams;
        session = await stripe.financialConnections.sessions.create(relinkParams);
        relinkSucceeded = true;
        console.log("[FC-SESSION] Relink session created:", session.id);
      } catch (relinkError: unknown) {
        if (!isRelinkOptionsRejected(relinkError)) {
          throw relinkError;
        }
        // relink_options is in private beta and may be rejected — fall back
        // to a normal session. Task 5's identity matching (design §4.2) is
        // what makes this fallback survivable: a fresh link lands on the
        // correct row by (institution, last4) rather than an arbitrary one.
        console.warn("[FC-SESSION] relink_options rejected by Stripe (private beta) — falling back to a normal session");
        session = await stripe.financialConnections.sessions.create(baseSessionParams);
      }
    } else {
      session = await stripe.financialConnections.sessions.create(baseSessionParams);
    }

    const mode = resolveSessionMode(attemptedRelink, relinkSucceeded);

    console.log("[FC-SESSION] Session created successfully:", session.id, "mode:", mode);

    return new Response(
      JSON.stringify({
        clientSecret: session.client_secret,
        sessionId: session.id,
        mode,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error("[FC-SESSION] Error:", errorMessage);
    
    return new Response(
      JSON.stringify({ error: errorMessage }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      }
    );
  }
});
