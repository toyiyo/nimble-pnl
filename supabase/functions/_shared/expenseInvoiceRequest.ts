// OpenRouter request body for expense invoice OCR.
// This module has no imports, so Deno and Vitest can both load it.

// The models in fallback order. OpenRouter tries the next model when one fails.
// openai/gpt-6-luna is not in the list: it read the photo total wrong in 6 of 6 runs.
export const OCR_MODELS = [
  "google/gemini-3.1-flash-lite",
  "anthropic/claude-haiku-5.5",
  "google/gemini-3.5-flash-lite",
] as const;

export const OCR_MAX_TOKENS = 4000;

export type OpenRouterContentPart =
  | { type: "text"; text: string }
  | { type: "file"; file: { file_data: string; filename: string } }
  | { type: "image_url"; image_url: { url: string } };

export interface OpenRouterRequestBody {
  models: string[];
  messages: Array<{ role: string; content: string | OpenRouterContentPart[] }>;
  max_tokens: number;
  temperature: number;
}

// A PDF goes to the model as a native file part. There is no file-parser plugin.
export function buildRequestBody(
  systemPrompt: string,
  userPrompt: string,
  isPDF: boolean,
  mediaData: string,
): OpenRouterRequestBody {
  const mediaPart: OpenRouterContentPart = isPDF
    ? { type: "file", file: { file_data: mediaData, filename: "invoice.pdf" } }
    : { type: "image_url", image_url: { url: mediaData } };

  return {
    models: [...OCR_MODELS],
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: [{ type: "text", text: userPrompt }, mediaPart] },
    ],
    max_tokens: OCR_MAX_TOKENS,
    temperature: 0.1,
  };
}
