/*
 * TTS agent.
 *
 * Strategy:
 *   1. If LIVE_TTS=none → return null (silent, captions only).
 *   2. Otherwise, use OpenAI tts-1-hd (voice "nova") since we already have the key.
 *   3. Future: Kokoro local TTS via a Python subprocess (skipped for now — can be
 *      added by mirroring TextVis 3D/agents/kokoro-tts-agent.mjs).
 *
 * Returns { base64, mime, durationEstimate } or null on failure.
 */
import OpenAI from 'openai';

const TTS_PROVIDER  = (process.env.LIVE_TTS || 'openai').toLowerCase();
const TTS_MODEL     = process.env.LIVE_TTS_MODEL || 'tts-1-hd';
const TTS_VOICE     = process.env.LIVE_TTS_VOICE || 'nova';
const TTS_FORMAT    = 'mp3';
const TTS_MIME      = 'audio/mpeg';

let client = null;
function getClient() {
  if (client) return client;
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  client = new OpenAI({ apiKey: key });
  return client;
}

function estimateDurationMs(text) {
  // Rough: ~160 words per minute conversational narration.
  const words = (text || '').trim().split(/\s+/).length;
  return Math.max(1000, Math.round((words / 160) * 60 * 1000));
}

function clampText(text) {
  if (!text) return '';
  if (text.length <= 1500) return text;
  return text.slice(0, 1500);
}

export async function generateAudio(text, { voice } = {}) {
  if (TTS_PROVIDER === 'none') return null;
  const cleaned = clampText((text || '').trim());
  if (!cleaned) return null;

  if (TTS_PROVIDER === 'openai') {
    const c = getClient();
    if (!c) {
      console.warn('[tts] OPENAI_API_KEY not set — skipping audio');
      return null;
    }
    try {
      const resp = await c.audio.speech.create({
        model: TTS_MODEL,
        voice: voice || TTS_VOICE,
        input: cleaned,
        format: TTS_FORMAT,
      });
      const buf = Buffer.from(await resp.arrayBuffer());
      return {
        base64: buf.toString('base64'),
        mime: TTS_MIME,
        bytes: buf.length,
        durationEstimate: estimateDurationMs(cleaned),
        provider: 'openai',
      };
    } catch (e) {
      console.error('[tts] openai failed:', e.message || e);
      return null;
    }
  }

  console.warn('[tts] unknown provider:', TTS_PROVIDER);
  return null;
}
