// The models of get_ai_insights, in the order of the calls.

// Model configurations (prioritize reliable tool-calling models)
export const MODELS = [
  // Finance-optimized models
  {
    name: "Gemini 2.5 Flash Lite",
    id: "google/gemini-2.5-flash-lite",
    supportsTools: true,
    reliableTools: true,
    cost: 1,
  },
  {
    name: "Gemini 3.5 Flash Lite",
    id: "google/gemini-3.5-flash-lite",
    supportsTools: true,
    reliableTools: true,
    cost: 2,
  },
  {
    name: "Gemini 3 Flash Preview",
    id: "google/gemini-3-flash-preview",
    supportsTools: true,
    reliableTools: true,
    cost: 2,
  },
  {
    name: "Claude Haiku 5.5",
    id: "anthropic/claude-haiku-5.5",
    supportsTools: true,
    reliableTools: true,
    cost: 3,
  },
  {
    name: "GPT-4o Mini",
    id: "openai/gpt-4o-mini",
    supportsTools: true,
    reliableTools: true,
    cost: 4,
  },
  // Additional models
  {
    name: "Llama 4 Maverick",
    id: "meta-llama/llama-4-maverick",
    supportsTools: true,
    reliableTools: false,
    cost: 5,
  },
  {
    name: "Gemma 3 27B",
    id: "google/gemma-3-27b-it",
    supportsTools: true,
    reliableTools: false,
    cost: 5,
  },
];
