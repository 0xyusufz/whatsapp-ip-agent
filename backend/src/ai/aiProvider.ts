import { env } from '../config/env';

export type AuthorizeAIRequest = () => Promise<boolean>;

async function callGemini(
  systemInstruction: string,
  prompt: string,
  apiKey: string,
  authorizeRequest: AuthorizeAIRequest
): Promise<any | null> {
  const model = env.AI_MODEL || 'gemini-3.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const body = {
    system_instruction: {
      parts: [{ text: systemInstruction }]
    },
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          optionId: { type: 'STRING' },
          confidence: { type: 'NUMBER' }
        },
        required: ['optionId', 'confidence']
      }
    }
  };

  const timeoutMs = env.AI_TIMEOUT_MS || 5000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (!await authorizeRequest()) return null;
    let response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (response.status === 503) {
      await response.body?.cancel();
      console.warn('[AI Provider] Gemini returned HTTP 503; retrying once.');
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!await authorizeRequest()) return null;

      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    }

    if (!response.ok) {
      await response.body?.cancel();
      console.warn(`[AI Provider] Gemini request failed with HTTP ${response.status}.`);
      return null;
    }

    const json = await response.json();

    const textResult = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!textResult) {
      console.warn('[AI Provider] Gemini response had an invalid structure.');
      return null;
    }

    const parsed = JSON.parse(textResult);
    return parsed;
  } catch (err: any) {
    if (err instanceof Error && err.name === 'AbortError') {
      console.warn(`[AI Provider] API request timed out after ${timeoutMs}ms.`);
    } else {
      console.warn('[AI Provider] Gemini request failed.');
    }
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callGroq(
  systemInstruction: string,
  prompt: string,
  apiKey: string,
  authorizeRequest: AuthorizeAIRequest
): Promise<any | null> {
  const model = env.AI_MODEL || 'openai/gpt-oss-20b';
  const url = `https://api.groq.com/openai/v1/chat/completions`;

  const body = {
    model: model,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: prompt }
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "questionnaire_choice",
        strict: true,
        schema: {
          type: "object",
          properties: {
            optionId: { type: "string" },
            confidence: { type: "number" }
          },
          required: ["optionId", "confidence"],
          additionalProperties: false
        }
      }
    }
  };

  const timeoutMs = env.AI_TIMEOUT_MS || 5000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (!await authorizeRequest()) return null;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!response.ok) {
      await response.body?.cancel();
      console.warn(`[AI Provider] Groq request failed with HTTP ${response.status}.`);
      return null;
    }

    const json = await response.json();
    const textResult = json?.choices?.[0]?.message?.content;
    if (!textResult) {
      console.warn('[AI Provider] Groq response had an invalid structure.');
      return null;
    }

    const parsed = JSON.parse(textResult);
    return parsed;
  } catch (err: any) {
    if (err instanceof Error && err.name === 'AbortError') {
      console.warn(`[AI Provider] Groq API request timed out after ${timeoutMs}ms.`);
    } else {
      console.warn('[AI Provider] Groq request failed.');
    }
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export const aiProvider = {
  async callModel(
    systemInstruction: string,
    prompt: string,
    authorizeRequest: AuthorizeAIRequest
  ): Promise<any | null> {
    const apiKey = env.AI_API_KEY;
    if (!apiKey) {
      return null;
    }
    if (env.AI_PROVIDER === 'groq') {
      return callGroq(systemInstruction, prompt, apiKey, authorizeRequest);
    }

    return callGemini(systemInstruction, prompt, apiKey, authorizeRequest);
  }
};
