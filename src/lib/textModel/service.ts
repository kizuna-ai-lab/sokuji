// src/lib/textModel/service.ts
//
// The text-model services, by name. Apart from the client, which carries the desktop transport: the reasoning rules
// need only the name, and the mobile app type-checks them through the notes it shares (vendor/sokuji).
export type TextModelService = 'openai' | 'gemini' | 'compatible';
