import fs from 'fs/promises';
import path from 'path';

// using native fetch available in Node >= 18

import { GoogleGenAI } from '@google/genai';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

const delay = (ms: number) => new Promise(res => setTimeout(res, ms));

const CACHE_FILE = path.join(process.cwd(), 'data', 'cache.json');

async function readCache(): Promise<Record<string, any>> {
  try {
    const data = await fs.readFile(CACHE_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (err) {
    return {};
  }
}

async function writeCache(cache: Record<string, any>) {
  await fs.writeFile(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8');
}

async function getPlayers(): Promise<any[]> {
  try {
    const data = await fs.readFile(path.join(process.cwd(), 'data', 'players.json'), 'utf-8');
    return JSON.parse(data);
  } catch (err) {
    return [];
  }
}

interface HistoryItem {
  question: string;
  answer: string;
}

async function callGemini(prompt: string, modelName: string = "gemini-2.5-flash") {
  const cache = await readCache();
  if (cache[prompt]) {
    console.log("Using cached response for prompt");
    return cache[prompt];
  }

  // Add a 1-second pause to stay under the RPM limit
  await delay(1000); 

  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set");
  }

  try {
    console.log(`Calling Gemini API with model: ${modelName}`);
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.7,
        responseMimeType: "application/json",
      }
    });

    if (!response.text) {
      throw new Error("Empty response from Gemini API");
    }

    let text = response.text;
    // Remove markdown code blocks if present
    text = text.replace(/^```json\n?/, "").replace(/```\n?$/, "").trim();

    const result = JSON.parse(text);
    const updatedCache = await readCache();
    updatedCache[prompt] = result;
    await writeCache(updatedCache);
    return result;
  } catch (error: any) {
    console.error(`Gemini API Error (${modelName}):`, error.message || error);
    
    // Attach status to error if not present
    const status = error.status || (error.message?.includes("503") ? 503 : error.message?.includes("429") ? 429 : 500);
    error.status = status;
    
    throw error;
  }
}

async function callGeminiWithRetry(prompt: string, retries = 3) {
  const models = ["gemini-2.5-flash", "gemini-3.1-flash-live-preview"];
  
  for (let i = 0; i < retries; i++) {
    // Try each model in sequence if we hit high demand or rate limits
    for (const model of models) {
      try {
        return await callGemini(prompt, model);
      } catch (error: any) {
        const isRetryable = error.status === 429 || error.status === 503 || error.message?.includes("high demand");
        
        if (isRetryable) {
          console.log(`Model ${model} failed with ${error.status}. Trying next model or retrying...`);
          await delay(2000 * (i + 1));
          continue; // Try next model in the list
        }
        throw error; // Non-retryable error
      }
    }
  }
  throw new Error("All Gemini models are currently experiencing high demand. Please try again in a few minutes.");
}

export const engine = {
  async generateQuestion(history: HistoryItem[]): Promise<string> {
    const players = await getPlayers();
    const playerNames = players.map(p => p.name).join(", ");
    
    const prompt = `You are the IPL Akinator. You must guess which IPL cricket player the user is thinking of from this specific list: [${playerNames}].
This is the very first question of the game. Ask a strategic Yes/No question to narrow down this specific pool of players efficiently.
You only have 8 questions total for the whole game.
Output JSON only: { "type": "question", "question": "Your question here?" }`;

    const result = await callGeminiWithRetry(prompt);
    return result.question || "Does your player play for India?";
  },

  async makeGuess(history: HistoryItem[]): Promise<{ guess: string; confidence: number }> {
    const players = await getPlayers();
    const historyText = history.map((h, i) => `Q${i + 1}: ${h.question} | A${i + 1}: ${h.answer}`).join("\n");
    
    const prompt = `You are the IPL Akinator. You must guess the player from this list: [${players.map(p => p.name).join(", ")}].
History:
${historyText}

Based on this, make your absolute best guess from the provided list.
Output JSON only: { "type": "guess", "guess": "Player Name", "confidence": 99 }`;

    const result = await callGeminiWithRetry(prompt);
    return {
      guess: result.guess || "MS Dhoni",
      confidence: result.confidence || 90
    };
  },

  async processNextAction(history: HistoryItem[], questionCount: number): Promise<{ type: "question" | "guess", question?: string, guess?: string, confidence?: number }> {
    const players = await getPlayers();
    const playerNames = players.map(p => p.name).join(", ");
    const historyText = history.map((h, i) => `Q${i + 1}: ${h.question} | A${i + 1}: ${h.answer}`).join("\n");
    
    const prompt = `You are the IPL Akinator. You are narrowing down a player from this list: [${playerNames}].
Current History:
${historyText}

Question Count: ${questionCount} / 8.
Rules:
1. You MUST ask exactly 8 questions before making a final guess.
2. Since questionCount is ${questionCount}, if ${questionCount} < 8, you MUST ask a strategic YES/NO question.
3. If ${questionCount} === 8, you MUST make your final guess.
4. Do not repeat questions.
5. You MUST eventually guess a player that is in the provided list.

Output JSON only:
If asking: { "type": "question", "question": "..." }
If guessing: { "type": "guess", "guess": "...", "confidence": ... }`;

    const result = await callGeminiWithRetry(prompt);
    return result;
  }
};
