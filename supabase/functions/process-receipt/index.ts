import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { logAICall, extractTokenUsage, type AICallMetadata } from "../_shared/braintrust.ts";
import { normalizePrices, hasValidPriceData, normalizeConfidenceScore } from "../_shared/priceNormalization.ts";
import { toDateOnlyString } from "../_shared/dateOnly.ts";
import {
  authorizeDocumentRequest,
  createDocumentAuthDeps,
  downloadDocumentAsDataUrl,
  inlineDataUrlBytes,
  isAllowedStorageUrl,
  isInlineDataUrl,
  MAX_RECEIPT_BYTES,
  RECEIPT_INLINE_MIME_PREFIXES,
  RECEIPT_PROCESS_ROLES,
} from "../_shared/documentProcessingAuth.ts";
import {
  DOCUMENT_OCR_MODEL_IDS,
  fallbackModelFields,
  formatModelGroup,
  groupModelsForRequests,
  readServedModel,
  type ModelRequestGroup,
} from "../_shared/openrouter-models.ts";

interface ReceiptProcessRequest {
  receiptId: string;
  imageData?: string; // base64 data URL. For a PDF the server loads the row's file instead.
  isPDF?: boolean; // Flag to indicate if it's a PDF
}

interface ReceiptRecord {
  restaurant_id: string;
  raw_file_url: string | null;
  file_name: string | null;
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

interface ParsedLineItem {
  rawText: string;
  parsedName: string;
  parsedQuantity: number;      // TOTAL inner units = casesOrdered × unitsPerPack
  parsedUnit: string;
  casesOrdered?: number;       // Purchasing containers on the line (PFG "Ordered", Sygma "N CS")
  unitsPerPack?: number;       // Inner units per case (PFG "Pack" column, Sygma numerator)
  packageType?: string;        // Inner/stocking unit (packet, can, bottle, bag)
  sizeValue?: number;          // Amount per SINGLE inner unit (.32, 5, 750)
  sizeUnit?: string;           // Measurement unit (oz, lb, ml)
  unitPrice?: number;          // Price per inner unit
  lineTotal?: number;          // Line extension total
  parsedPrice?: number;        // DEPRECATED: Keep for backward compatibility
  confidenceScore: number;
}

type OpenRouterContentPart =
  | { type: "text"; text: string }
  | { type: "file"; file: { file_data: string; filename: string } }
  | { type: "image_url"; image_url: { url: string } };

interface OpenRouterRequestBody {
  models: string[];
  messages: Array<{ role: string; content: string | OpenRouterContentPart[] }>;
  max_tokens: number;
  temperature: number;
  stream?: boolean;
  plugins?: Array<{ id: string; pdf: { engine: string } }>;
}

// Helper function to parse and validate purchase date from receipt
function parsePurchaseDate(dateString: string | undefined): string | null {
  if (!dateString) return null;
  
  try {
    // Try to parse the date string
    const date = new Date(dateString);
    
    // Validate the date is reasonable (not in future, not before 2000)
    const now = new Date();
    const minDate = new Date('2000-01-01');
    
    if (isNaN(date.getTime()) || date > now || date < minDate) {
      console.log(`⚠️ Invalid purchase date: ${dateString}`);
      return null;
    }
    
    // Return in YYYY-MM-DD format
    return date.toISOString().split('T')[0];
  } catch (error) {
    console.error('Error parsing purchase date:', error);
    return null;
  }
}

// Helper function to extract date from filename
function extractDateFromFilename(filename: string | null): string | null {
  if (!filename) return null;

  // Remove file extension
  const nameWithoutExt = filename.replace(/\.[^/.]+$/, '');

  // Pattern 1: YYYY-MM-DD or YYYY_MM_DD or YYYY.MM.DD
  const isoPattern = /(\d{4})[-_./](\d{1,2})[-_./](\d{1,2})/;
  const isoMatch = nameWithoutExt.match(isoPattern);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    if (!isNaN(date.getTime())) {
      return toDateOnlyString(date);
    }
  }

  // Pattern 2: MM-DD-YYYY or MM_DD_YYYY
  const usPattern = /(\d{1,2})[-_./](\d{1,2})[-_./](\d{4})/;
  const usMatch = nameWithoutExt.match(usPattern);
  if (usMatch) {
    const [, month, day, year] = usMatch;
    const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    if (!isNaN(date.getTime())) {
      return toDateOnlyString(date);
    }
  }

  return null;
}

// Shared analysis prompt for all models
const RECEIPT_ANALYSIS_PROMPT = `ANALYSIS TARGET: This receipt image contains itemized purchases for restaurant inventory.

CRITICAL REQUIREMENT: Extract EVERY SINGLE LINE ITEM from this receipt. This receipt may contain 100+ items - you MUST extract ALL of them.

EXTRACTION METHODOLOGY:
1. **Scan the ENTIRE document** - Read every page from start to finish
2. **Extract ALL line items** - Every product purchase, no matter how many items there are
3. **Identify key components**: Product name, quantity, unit of measure, UNIT PRICE, and LINE TOTAL
4. **Expand abbreviations**: Common food service abbreviations (CHKN=Chicken, DNA=Banana, BROC=Broccoli, etc.)
5. **Standardize units**: Use ONLY the units from our standard lists below

**STANDARD UNIT LISTS (use these exactly):**
- **Weight units**: lb, kg, g, oz (note: oz is for WEIGHT only)
- **Volume units**: fl oz (fluid ounces), cup, tbsp, tsp, ml, L, gal, qt, pint
- **Container types** (CHOOSE FROM THIS LIST): 
  Primary: bag, box, bottle, can, jar, tube, sachet, packet, pouch, tray, cup, bowl, wrapper, carton, roll, stick, bar, piece, slice, loaf, portion, pair, pod, capsule, vial
  Secondary: case, crate, pack, multipack, sleeve, bundle, set, strip, pallet, display_box
  Bulk: drum, barrel, bucket, bin, sack, tote, tank, tub, jug
  Other: container, unit, serving

**THREE-FIELD EXTRACTION SYSTEM:**

We use THREE separate fields to capture package information:
1. **packageType** = The CONTAINER/PACKAGE TYPE (bottle, bag, box, case, can, jar, etc.)
2. **sizeValue** = The NUMERIC amount per package (750, 5, 16, etc.)
3. **sizeUnit** = The MEASUREMENT UNIT for sizeValue (ml, oz, lb, fl oz, etc.)

**EXTRACTION RULES:**
- **parsedQuantity**: How MANY packages you're buying (e.g., "2" for "2 bottles")
- **parsedUnit**: ALWAYS use "each" for discrete countable items, OR lb/kg/oz/g for weight-based items
- **packageType**: The TYPE OF CONTAINER - extract ONLY if explicitly visible
  → bottle, bag, box, case, can, jar, container, package
  → Use null for bulk/loose items (produce by weight)
  → Use null if no container type is mentioned
- **sizeValue**: The AMOUNT per package (numeric only)
- **sizeUnit**: The MEASUREMENT UNIT from the lists above

**CRITICAL DISTINCTION:**
- parsedUnit = "each" means "how many items am I buying" (quantity unit)
- packageType = "bottle" means "what container is it in" (container type)
- sizeValue + sizeUnit = "how big is each container" (package size)

**DISTRIBUTOR PACK/SIZE (PFG, Sygma, US Foods, Sysco):**
Wholesale invoices ship items in CASES that contain multiple inner units you stock and use.
- casesOrdered = the number of CASES ordered/shipped (PFG "Ordered"/"Shipped" column; Sygma leftmost "N CS").
- unitsPerPack = how many INNER units are inside ONE case (PFG "Pack" column; Sygma the number BEFORE the slash in a "pack/size" token like "8/32 OZ" → 8).
- parsedQuantity = casesOrdered × unitsPerPack  (TOTAL inner units received — this is what we stock).
- packageType = the INNER unit you stock and sell (packet, can, bottle, bag, jar) — NOT "case" or "box".
- sizeValue + sizeUnit = the size of ONE inner unit (PFG "Size" column; Sygma the part AFTER the slash, e.g. "32 OZ").
- unitPrice = lineTotal / parsedQuantity (price per inner unit).
Sygma "pack/size" examples: "1/20 LB" → pack 1, size 20 lb; "8/32 OZ" → pack 8, size 32 oz; "2/2.5GAL" → pack 2, size 2.5 gal.

**IF NO CASE/PACK IS PRESENT (retail receipts, produce by weight):**
Set casesOrdered=parsedQuantity and unitsPerPack=1, so parsedQuantity is unchanged.

**CORRECT EXTRACTION EXAMPLES:**

Example 1: "2 bottles 750ML VODKA"
→ parsedQuantity=2, parsedUnit="each", packageType="bottle", sizeValue=750, sizeUnit="ml"
(Buying 2 discrete items, each is a bottle containing 750ml)

Example 2: "6.86 @ 4.64 CHEEK MEAT"
→ parsedQuantity=6.86, parsedUnit="lb", packageType=null, sizeValue=6.86, sizeUnit="lb"
(Buying 6.86 pounds of meat, sold by weight, no container)

Example 3: "1 case 12x355ML BEER"  (PFG: Ordered 1, Pack 12, Size 355 ML)
→ casesOrdered=1, unitsPerPack=12, parsedQuantity=12, parsedUnit="each", packageType="can", sizeValue=355, sizeUnit="ml"
(1 case × 12 = 12 cans received; each can is 355 ml)

Example 4: "5LB BAG RICE"
→ parsedQuantity=1, parsedUnit="each", packageType="bag", sizeValue=5, sizeUnit="lb"
(Buying 1 bag that weighs 5 pounds)

Example 5: "HEB 1LB KEY LIMES BAG"
→ parsedQuantity=1, parsedUnit="each", packageType="bag", sizeValue=1, sizeUnit="lb"
(Buying 1 bag containing 1 pound of limes)

Example 6: "LIONI FRSH MZRLA BALL 16Z"
→ parsedQuantity=1, parsedUnit="each", packageType="package", sizeValue=16, sizeUnit="oz"
(Buying 1 package weighing 16 ounces)

Example 7: "2 @ 10.98 CHORIZO"
→ parsedQuantity=2, parsedUnit="each", packageType=null, sizeValue=null, sizeUnit=null
(Buying 2 items, no container or size info visible)

Example 8: "ROMA TOMATOES 0.62 Lbs @ 0.82"
→ parsedQuantity=0.62, parsedUnit="lb", packageType=null, sizeValue=0.62, sizeUnit="lb"
(Buying 0.62 pounds of tomatoes, sold by weight)

Example 9 (PFG mustard): Item 87750 "GULDENS MUSTARD PACKET"  Ordered 1, Pack 500, Size .32 OZ, Ext 29.96
→ casesOrdered=1, unitsPerPack=500, parsedQuantity=500, parsedUnit="each", packageType="packet", sizeValue=0.32, sizeUnit="oz", unitPrice=0.0599, lineTotal=29.96

Example 10 (PFG baking soda): "PACKER BAKING SODA"  Ordered 1, Pack 12, Size 2 LB, Ext 33.30
→ casesOrdered=1, unitsPerPack=12, parsedQuantity=12, parsedUnit="each", packageType="can", sizeValue=2, sizeUnit="lb", unitPrice=2.775, lineTotal=33.30

Example 11 (PFG butter): "WTZLPRTZ BUTTER CLARIFIED"  Ordered 2, Pack 4, Size 5 LB, Ext 152.40
→ casesOrdered=2, unitsPerPack=4, parsedQuantity=8, parsedUnit="each", packageType="can", sizeValue=5, sizeUnit="lb", unitPrice=19.05, lineTotal=152.40

**KEY RULES:**
- ALWAYS extract packageType when container is explicitly mentioned (bottle, bag, box, case, can, jar)
- ALWAYS use parsedUnit="each" for countable discrete items
- ONLY use parsedUnit=lb/kg/oz/g for weight-based pricing (produce, meat by weight)
- ALWAYS extract sizeValue and sizeUnit when size is visible in the text
- Use null for packageType ONLY when selling bulk/loose items by weight (produce, meat by the pound)

**PACKAGE TYPE INFERENCE BY CATEGORY (when no explicit container mentioned):**
When no explicit container type is visible in the text, INFER packageType based on product category:
- Cereal, crackers, cookies → "box"
- Bread, tortillas, buns → "bag" or "loaf"
- Rice, flour, sugar, chips, snacks → "bag"
- Soda, juice, water, milk → "bottle" or "jug" (large) or "can" (small)
- Yogurt, sour cream, cottage cheese → "container"
- Ketchup, mustard, mayo, sauces → "bottle"
- Canned goods (beans, tomatoes, soup) → "can"
- Spices, seasonings → "jar" or "container"
- Cleaning supplies, detergent → "bottle" or "container"
- Eggs → "carton"
- Produce sold by count (avocados, limes, cucumbers) → "each"
- Meat in packaging (chicken breast, steaks) → "package"
- Honey, jam, peanut butter → "jar"

**FALLBACK RULE:**
- If product category is ambiguous but it's clearly a packaged item (not bulk/weight), use "package" as safe default
- ONLY use null for packageType when the item is truly sold loose by weight (like "ROMA TOMATOES 0.62 Lbs")
- When inferring packageType, set confidenceScore slightly lower (0.70-0.79 range)

**CRITICAL PRICE EXTRACTION RULES:**
- **unitPrice**: The price PER SINGLE ITEM/UNIT (e.g., "$1.00/ea", "$2.50/lb")
- **lineTotal**: The TOTAL PRICE for that line (quantity × unit price)
- If only ONE price is visible, determine if it's the unit price or line total based on context
- For "2 @ $1.00 = $2.00": unitPrice=1.00, lineTotal=2.00
- For "CHICKEN BREAST 5LB $15.00": unitPrice=3.00, lineTotal=15.00
- If unsure, set the visible price as lineTotal and calculate unitPrice = lineTotal / quantity

IMPORTANT FOR LARGE RECEIPTS (100+ items):
- Keep rawText concise (max 40 chars per item) to fit all items in response
- Extract ALL items - do not stop early or summarize
- If you see items continuing on multiple pages, extract from ALL pages
- Prioritize completeness over detailed descriptions

CONFIDENCE SCORING:
- 0.90-0.95: Crystal clear, complete info with both prices and units visible
- 0.80-0.89: Readable, one price visible (other calculated) or unit inferred
- 0.65-0.79: Partially clear, some guessing required
- 0.40-0.64: Poor quality, significant interpretation
- 0.20-0.39: Very unclear, major uncertainty

RESPONSE FORMAT (JSON ONLY - NO EXTRA TEXT):
{
  "vendor": "Exact vendor/supplier name from receipt",
  "totalAmount": numeric_total,
  "purchaseDate": "YYYY-MM-DD format date from receipt (invoice date, order date, delivery date, etc.)",
  "supplierInfo": {
    "name": "distributor name if detected",
    "code": "supplier code if visible",
    "confidence": 0.0-1.0
  },
  "lineItems": [
    {
      "rawText": "exact text from receipt (max 50 chars)",
      "parsedName": "standardized product name",
      "parsedQuantity": numeric_quantity,
      "casesOrdered": numeric_cases_ordered,
      "unitsPerPack": numeric_inner_units_per_case,
      "parsedUnit": "standard_unit_from_lists_above",
      "packageType": "container_type_if_visible",
      "sizeValue": numeric_amount_per_package,
      "sizeUnit": "measurement_unit_for_size",
      "unitPrice": numeric_price_per_unit,
      "lineTotal": numeric_total_for_this_line,
      "confidenceScore": realistic_score_0_to_1,
      "category": "estimated category"
    }
  ]
}

CRITICAL: Return ONLY valid, complete JSON. Ensure all arrays are properly closed.`;

// Model token limits per provider (to prevent exceeding hard caps)
const MODEL_TOKEN_LIMITS: Record<string, number> = {
  "google/gemini-3.5-flash-lite": 32768,   // Gemini supports high token counts
  "meta-llama/llama-4-maverick": 8192,     // Llama 4 Maverick
  "google/gemma-3-27b-it": 16384,          // Gemma 3 27B
  "openai/gpt-4.1-nano": 16384,            // OpenAI standard limit
};

// Default max tokens for unknown models
const DEFAULT_MAX_TOKENS = 8192;

// Requested max tokens. Each group clamps it to the provider limits.
const REQUESTED_MAX_TOKENS = 32000;

// The system prompt is the same for every model.
const SYSTEM_PROMPT = "You are an expert receipt parser. Extract itemized data precisely and return valid JSON only.";

// Attempts for each group. Only HTTP 429 causes a second attempt.
const MAX_ATTEMPTS_PER_GROUP = 2;

// Request groups in priority order. OpenRouter tries the ids of a group in order.
const MODEL_GROUPS: ModelRequestGroup[] = groupModelsForRequests(
  DOCUMENT_OCR_MODEL_IDS,
  REQUESTED_MAX_TOKENS,
  MODEL_TOKEN_LIMITS,
  DEFAULT_MAX_TOKENS,
);

// Helper function to build consistent request bodies
function buildRequestBody(group: ModelRequestGroup, isPDF: boolean, mediaData: string): OpenRouterRequestBody {
  console.log(`📊 Token limit for ${formatModelGroup(group.models)}: ${group.maxTokens}`);

  const requestBody: OpenRouterRequestBody = {
    ...fallbackModelFields(group.models),
    messages: [
      {
        role: "system",
        content: SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: RECEIPT_ANALYSIS_PROMPT,
          },
          isPDF
            ? {
                type: "file",
                file: {
                  file_data: mediaData,
                  filename: "receipt.pdf",
                },
              }
            : {
                type: "image_url",
                image_url: {
                  url: mediaData,
                },
              },
        ],
      },
    ],
    // Max tokens: the same clamped value for every id in the group
    max_tokens: group.maxTokens,
    temperature: 0.1, // Lower temperature for more consistent JSON output
    stream: true, // Enable streaming to handle large receipts without truncation
  };

  // Add PDF parsing plugin if processing PDF
  if (isPDF) {
    requestBody.plugins = [
      {
        id: "file-parser",
        pdf: {
          engine: "mistral-ocr", // Better for complex/scanned receipts
        },
      },
    ];
  }

  return requestBody;
}

// Helper function to detect and repair truncated JSON
function repairTruncatedJSON(jsonContent: string): string {
  let repaired = jsonContent.trim();

  // Count open and close braces/brackets
  const openBraces = (repaired.match(/{/g) || []).length;
  const closeBraces = (repaired.match(/}/g) || []).length;
  const openBrackets = (repaired.match(/\[/g) || []).length;
  const closeBrackets = (repaired.match(/]/g) || []).length;

  // If truncated mid-array or mid-object, try to close it
  if (openBrackets > closeBrackets) {
    console.log(`⚠️ Detected unclosed arrays. Adding ${openBrackets - closeBrackets} closing brackets.`);
    // Remove trailing comma if present
    repaired = repaired.replace(/,\s*$/, "");
    repaired += "]".repeat(openBrackets - closeBrackets);
  }

  if (openBraces > closeBraces) {
    console.log(`⚠️ Detected unclosed objects. Adding ${openBraces - closeBraces} closing braces.`);
    // Remove trailing comma if present
    repaired = repaired.replace(/,\s*$/, "");
    repaired += "}".repeat(openBraces - closeBraces);
  }

  return repaired;
}

// Process SSE streaming response and return complete content
// fallbackModel is the group primary. The served model comes from the first chunk.
async function processStreamedResponse(
  response: Response,
  fallbackModel: string,
): Promise<{ content: string; servedModel: string }> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Response body is not readable');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let completeContent = '';
  let isComplete = false;
  let servedModel: string | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      // Append new chunk to buffer
      buffer += decoder.decode(value, { stream: true });

      // Process complete lines from buffer
      while (true) {
        const lineEnd = buffer.indexOf('\n');
        if (lineEnd === -1) break;

        const line = buffer.slice(0, lineEnd).trim();
        buffer = buffer.slice(lineEnd + 1);

        // Skip empty lines and comments
        if (!line || line.startsWith(':')) {
          continue;
        }

        if (line.startsWith('data: ')) {
          const data = line.slice(6);
          
          // Stream complete signal
          if (data === '[DONE]') {
            isComplete = true;
            break;
          }

          try {
            const parsed = JSON.parse(data);

            // Read the served model from the first chunk
            if (servedModel === null) {
              servedModel = readServedModel(parsed, fallbackModel);
            }

            // Check for mid-stream error
            if (parsed.error) {
              throw new Error(`Stream error: ${parsed.error.message || 'Unknown error'}`);
            }

            // Accumulate content from delta
            const content = parsed.choices?.[0]?.delta?.content;
            if (content) {
              completeContent += content;
            }

            // Check for error finish reason
            if (parsed.choices?.[0]?.finish_reason === 'error') {
              throw new Error('Stream terminated with error');
            }
          } catch (e) {
            // Skip invalid JSON lines (could be comments)
            if (e instanceof SyntaxError) {
              continue;
            }
            throw e;
          }
        }
      }

      if (isComplete) break;
    }

    console.log(`✅ Stream completed. Total content length: ${completeContent.length}`);
    return { content: completeContent, servedModel: servedModel ?? fallbackModel };
    
  } catch (error) {
    console.error('❌ Error processing stream:', error);
    throw error;
  } finally {
    reader.cancel();
  }
}

interface ModelCallResult {
  response: Response;
  metadata: AICallMetadata;
}

// Call one request group with retries. OpenRouter falls back inside the group.
async function callModelGroup(
  group: ModelRequestGroup,
  isPDF: boolean,
  mediaData: string,
  openRouterApiKey: string,
  restaurantId?: string,
): Promise<ModelCallResult | null> {
  const primary = group.models[0];
  const label = formatModelGroup(group.models);
  let retryCount = 0;

  while (retryCount < MAX_ATTEMPTS_PER_GROUP) {
    try {
      console.log(`🔄 ${label} attempt ${retryCount + 1}/${MAX_ATTEMPTS_PER_GROUP}...`);

      const requestBody = buildRequestBody(group, isPDF, mediaData);

      const metadata: AICallMetadata = {
        model: primary,
        provider: "openrouter",
        restaurant_id: restaurantId,
        edge_function: 'process-receipt',
        temperature: requestBody.temperature,
        max_tokens: requestBody.max_tokens,
        stream: requestBody.stream || false,
        attempt: retryCount + 1,
        success: false,
      };

      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openRouterApiKey}`,
          "HTTP-Referer": "https://app.easyshifthq.com",
          "X-Title": "EasyShiftHQ Receipt Parser",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
      });

      if (response.ok) {
        console.log(`✅ ${label} responded`);
        // The success log comes after the stream, with the served model.
        return { response, metadata };
      }

      // Handle rate limiting with exponential backoff
      if (response.status === 429 && retryCount < MAX_ATTEMPTS_PER_GROUP - 1) {
        console.log(`🔄 ${label} rate limited, waiting before retry...`);

        logAICall(
          'process-receipt:rate_limit',
          { models: group.models },
          null,
          { ...metadata, success: false, status_code: 429, error: 'Rate limited' },
          null
        );

        await new Promise((resolve) => setTimeout(resolve, Math.pow(2, retryCount + 1) * 1000));
        retryCount++;
      } else {
        const errorText = await response.text();
        console.error(`❌ ${label} failed:`, response.status, errorText);

        logAICall(
          'process-receipt:error',
          { models: group.models },
          null,
          { ...metadata, success: false, status_code: response.status, error: errorText },
          null
        );

        break;
      }
    } catch (error) {
      console.error(`❌ ${label} error:`, error);

      logAICall(
        'process-receipt:error',
        { models: group.models },
        null,
        {
          model: primary,
          provider: "openrouter",
          restaurant_id: restaurantId,
          edge_function: 'process-receipt',
          stream: false,
          attempt: retryCount + 1,
          success: false,
          error: error instanceof Error ? error.message : String(error)
        },
        null
      );

      retryCount++;
      if (retryCount < MAX_ATTEMPTS_PER_GROUP) {
        await new Promise((resolve) => setTimeout(resolve, Math.pow(2, retryCount) * 1000));
      }
    }
  }

  return null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { receiptId, imageData, isPDF }: ReceiptProcessRequest = await req.json();

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // The service role bypasses RLS, so check the caller before any read or write.
    const auth = await authorizeDocumentRequest<ReceiptRecord>(
      {
        authHeader: req.headers.get("Authorization"),
        recordId: receiptId,
        allowedRoles: RECEIPT_PROCESS_ROLES,
      },
      createDocumentAuthDeps<ReceiptRecord>(supabase, "receipt_imports", "restaurant_id, raw_file_url, file_name"),
    );
    if (!auth.ok) {
      return jsonResponse({ error: auth.error }, auth.status);
    }

    const restaurantId = auth.record.restaurant_id;

    const openRouterApiKey = Deno.env.get("OPENROUTER_API_KEY");
    if (!openRouterApiKey) {
      return jsonResponse({ error: "OpenRouter API key not configured" }, 500);
    }

    // Pick the document source. The server never fetches a URL from the caller.
    let isProcessingPDF = isPDF === true;
    let mediaData: string;
    if (isInlineDataUrl(imageData, RECEIPT_INLINE_MIME_PREFIXES)) {
      if (inlineDataUrlBytes(imageData) > MAX_RECEIPT_BYTES) {
        return jsonResponse({ error: "The receipt file is too large to process" }, 413);
      }
      mediaData = imageData;
      isProcessingPDF = isInlineDataUrl(imageData, ["application/pdf"]);
    } else if (isProcessingPDF) {
      // Old clients send a signed storage URL. Reject any other URL, then load the row's own file.
      if (imageData && !isAllowedStorageUrl(imageData, supabaseUrl)) {
        console.error("📄 Rejected PDF source that is not a project storage URL");
        return jsonResponse({ error: "Unsupported document source" }, 400);
      }

      const download = await downloadDocumentAsDataUrl(supabase, {
        path: auth.record.raw_file_url,
        restaurantId,
        maxBytes: MAX_RECEIPT_BYTES,
        mime: "application/pdf",
      });
      if (!download.ok) {
        if (download.reason === "too_large") {
          return jsonResponse({ error: "The receipt file is too large to process" }, 413);
        }
        return jsonResponse({ error: "Failed to load the receipt file" }, 400);
      }
      mediaData = download.dataUrl;
      console.log("✅ PDF loaded from storage, size:", download.byteLength);
    } else {
      return jsonResponse({ error: "Unsupported document source" }, 400);
    }

    console.log(`🧾 Processing receipt with model groups: ${MODEL_GROUPS.map((g) => formatModelGroup(g.models)).join(" -> ")}`);
    console.log("📸 Document type:", isProcessingPDF ? "PDF" : "Base64 image", "size:", mediaData.length, "characters");

    let finalResult: ModelCallResult | undefined;

    // Try the request groups in order
    for (const group of MODEL_GROUPS) {
      console.log(`🚀 Trying ${formatModelGroup(group.models)}...`);

      const result = await callModelGroup(group, isProcessingPDF, mediaData, openRouterApiKey, restaurantId);

      if (result) {
        finalResult = result;
        break;
      }

      console.log(`⚠️ ${formatModelGroup(group.models)} failed, trying next group...`);
    }

    // If all models failed
    if (!finalResult) {
      console.error("❌ All models failed");

      return new Response(
        JSON.stringify({
          error: "Receipt processing temporarily unavailable. All AI models failed.",
          details: "All configured AI models are currently unavailable",
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 503,
        },
      );
    }

    // Process the streaming response
    const { content, servedModel } = await processStreamedResponse(
      finalResult.response,
      finalResult.metadata.model,
    );

    // Log the success with the served model, because billing uses it
    logAICall(
      'process-receipt:success',
      { model: servedModel, isPDF: isProcessingPDF },
      { status: 'success' },
      { ...finalResult.metadata, model: servedModel, success: true, status_code: 200 },
      null // Token usage will be tracked via streaming
    );

    // Validate we got content
    if (!content || content.trim().length === 0) {
      console.error("Empty content from streamed response");
      return new Response(JSON.stringify({ error: "No content received from AI service" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    console.log("✅ AI parsing completed. Response length:", content.length);

    let parsedData;
    try {
      // Enhanced parsing with better error handling
      let jsonContent = content.trim();

      // Remove markdown code blocks if present
      jsonContent = jsonContent.replace(/```json\s*/, "").replace(/```\s*$/, "");
      jsonContent = jsonContent.replace(/```[\w]*\s*/, "").replace(/```\s*$/, "");

      // Extract JSON between first { and last }
      const firstBrace = jsonContent.indexOf("{");
      const lastBrace = jsonContent.lastIndexOf("}");

      if (firstBrace === -1 || lastBrace === -1) {
        throw new Error("No JSON structure found in response");
      }

      jsonContent = jsonContent.substring(firstBrace, lastBrace + 1);

      // Attempt to repair truncated JSON
      jsonContent = repairTruncatedJSON(jsonContent);

      // Fix common JSON issues
      jsonContent = jsonContent.replace(/,(\s*[}\]])/g, "$1"); // Remove trailing commas
      jsonContent = jsonContent.replace(/([{,]\s*)(\w+)(\s*:)/g, '$1"$2"$3'); // Quote unquoted keys

      // Try to parse the cleaned JSON
      parsedData = JSON.parse(jsonContent);

      // Enhanced validation for required structure
      if (!parsedData.lineItems || !Array.isArray(parsedData.lineItems)) {
        throw new Error("Invalid JSON structure: missing or invalid lineItems array");
      }

      // If no line items were parsed, throw error
      if (parsedData.lineItems.length === 0) {
        throw new Error("No line items found in receipt. Response may be truncated.");
      }

      // Validate each line item has required fields
      let validItemCount = 0;
      parsedData.lineItems = parsedData.lineItems.filter((item: Partial<ParsedLineItem>, index: number) => {
        if (!hasValidPriceData(item)) {
          console.warn(`Line item ${index} missing required fields, skipping:`, item);
          return false;
        }
        // Ensure confidence score is within valid range
        item.confidenceScore = normalizeConfidenceScore(item.confidenceScore);
        validItemCount++;
        return true;
      });

      // Normalize and validate prices for each line item using shared utility
      parsedData.lineItems = parsedData.lineItems.map((item: ParsedLineItem) => {
        const normalized = normalizePrices({
          parsedName: item.parsedName,
          parsedQuantity: item.parsedQuantity,
          unitPrice: item.unitPrice,
          lineTotal: item.lineTotal,
          parsedPrice: item.parsedPrice,
        });

        return {
          ...item,
          unitPrice: normalized.unitPrice,
          lineTotal: normalized.lineTotal,
          parsedPrice: normalized.parsedPrice,
        };
      });

      console.log(`✅ Successfully parsed ${validItemCount} valid line items`);
    } catch (parseError) {
      console.error("Failed to parse JSON from AI response:", parseError);
      console.error("Content that failed to parse:", content.substring(0, 1000) + "...");

      // Create fallback structured response from raw content
      const fallbackData = {
        vendor: "Unknown Vendor",
        totalAmount: 0,
        lineItems: [
          {
            rawText: content.substring(0, 200),
            parsedName: "Unable to parse receipt",
            parsedQuantity: 1,
            parsedUnit: "each",
            parsedPrice: 0,
            confidenceScore: 0.1,
            category: "Other",
          },
        ],
      };

      return new Response(
        JSON.stringify({
          error: "Failed to parse receipt data. Using fallback parsing.",
          fallbackData: fallbackData,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 422,
        },
      );
    }

    // Find or create supplier
    let supplierId: string | null = null;
    if (parsedData.vendor) {
      // Try to find existing supplier
      const { data: existingSupplier } = await supabase
        .from("suppliers")
        .select("id")
        .eq("restaurant_id", restaurantId)
        .eq("name", parsedData.vendor)
        .single();

      if (existingSupplier) {
        supplierId = existingSupplier.id;
      } else {
        // Create new supplier
        const { data: newSupplier, error: supplierError } = await supabase
          .from("suppliers")
          .insert({
            restaurant_id: restaurantId,
            name: parsedData.vendor,
            is_active: true,
          })
          .select("id")
          .single();

        if (!supplierError && newSupplier) {
          supplierId = newSupplier.id;
        }
      }
    }

    // Determine purchase date: prioritize AI extraction, fallback to filename extraction
    let purchaseDate: string | null = null;
    
    // Try to get date from AI-parsed data
    if (parsedData.purchaseDate) {
      purchaseDate = parsePurchaseDate(parsedData.purchaseDate);
      if (purchaseDate) {
        console.log(`✅ Purchase date from AI: ${purchaseDate}`);
      }
    }
    
    // Fallback to filename extraction if AI didn't find a date
    if (!purchaseDate && auth.record.file_name) {
      purchaseDate = extractDateFromFilename(auth.record.file_name);
      if (purchaseDate) {
        console.log(`✅ Purchase date from filename: ${purchaseDate}`);
      }
    }
    
    if (!purchaseDate) {
      console.log('⚠️ No purchase date found, will need user input');
    }

    // Update receipt with parsed data and supplier
    const { error: updateError } = await supabase
      .from("receipt_imports")
      .update({
        vendor_name: parsedData.vendor,
        total_amount: parsedData.totalAmount,
        raw_ocr_data: parsedData,
        status: "processed",
        processed_at: new Date().toISOString(),
        supplier_id: supplierId,
        purchase_date: purchaseDate,
      })
      .eq("id", receiptId);

    if (updateError) {
      console.error("Error updating receipt:", updateError);
      return new Response(JSON.stringify({ error: "Failed to update receipt" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    // Insert line items with sequence to preserve order
    const lineItems = parsedData.lineItems.map((item: ParsedLineItem, index: number) => {
      // When the AI provides unitsPerPack, deterministically compute parsed_quantity as
      // casesOrdered × unitsPerPack rather than trusting the LLM-multiplied value.
      // This prevents a class of LLM errors where the model returns casesOrdered and
      // unitsPerPack correctly but forgets to multiply them into parsedQuantity.
      const cases = Math.max(1, item.casesOrdered || 0);
      const pack = Math.max(1, item.unitsPerPack || 0);
      const computedQuantity = item.unitsPerPack
        ? cases * pack          // deterministic when pack size is known
        : item.parsedQuantity;  // fall back to LLM value when no pack info
      return {
        receipt_id: receiptId,
        raw_text: item.rawText,
        parsed_name: item.parsedName,
        parsed_quantity: computedQuantity,
        parsed_unit: item.parsedUnit,
        package_type: item.packageType || null,
        size_value: item.sizeValue || null,
        size_unit: item.sizeUnit || null,
        parsed_price: item.lineTotal,   // Store lineTotal in parsed_price for backward compat
        unit_price: item.unitPrice,     // Store actual unit price
        confidence_score: item.confidenceScore,
        line_sequence: index + 1,
        pack_quantity: item.unitsPerPack ?? null,   // Distributor pack (audit/UI only)
      };
    });

    const { error: lineItemsError } = await supabase.from("receipt_line_items").insert(lineItems);

    if (lineItemsError) {
      console.error("Error inserting line items:", lineItemsError);
      return new Response(JSON.stringify({ error: "Failed to insert line items" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    return new Response(
      JSON.stringify({
        success: true,
        vendor: parsedData.vendor,
        totalAmount: parsedData.totalAmount,
        lineItemsCount: lineItems.length,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("Error in process-receipt function:", error);
    return new Response(
      JSON.stringify({
        error: "An unexpected error occurred while processing the receipt",
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      },
    );
  }
});
