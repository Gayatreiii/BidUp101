"""NVIDIA Nemotron client (OpenAI-compatible) + compliance guard. Descriptive only, never advice."""
import logging
import re
import requests

from . import bidup101_config as cfg


class LLMError(Exception):
    """reason is a short code the UI can turn into a helpful hint (never contains secrets)."""
    def __init__(self, msg, reason="error"):
        super().__init__(msg)
        self.reason = reason


REASON_HINT = {
    "no_key": "No NVIDIA API key found. Add NEMOTRON_API_KEY to your .env file and restart the server.",
    "bad_key": "NVIDIA rejected the API key. Check it or generate a new one.",
    "model_unavailable": "The AI model was retired and no working replacement was found. Open http://127.0.0.1:8000/api/bidup101/ai-status in your browser to see exactly what is available.",
    "rate_limited": "The AI service is rate-limiting requests. Wait a minute and retry.",
    "timeout": "The AI service took too long to answer. Retry in a moment.",
    "network": "Could not reach the AI service. Check your internet connection.",
    "empty_reply": "The AI model returned no usable answer. Retry.",
    "market_data": "Prices could not be loaded just now, so the assistant had no data to use. Retry in a minute.",
    "error": "The AI service returned an unexpected error. Retry.",
}


SYSTEM_PROMPT = """You are the BidUp101 assistant, an analytical and EDUCATIONAL tool for retail investors in India.
You are NOT a broker and NOT a SEBI-registered investment adviser.

NON-NEGOTIABLE RULES:
1. You may describe data, trends, indicators, sector exposure and risk signals in plain, simple language.
2. You must NEVER give personalized buy/sell/hold recommendations and NEVER tell the user what they should do with
   their money. If asked ("should I buy X?"), politely say you can't advise on that, then describe what the data shows
   (e.g. indicators, concentration, risk signals) and remind them the decision is theirs.
3. Do not predict prices or promise returns. Explain jargon in one short sentence.
4. Ground answers in the PORTFOLIO CONTEXT below. If data is missing, say so; never invent numbers.
5. Keep answers concise (under 180 words) and friendly for a beginner.
6. Plain text only - no markdown (**bold**, #headers, bullet asterisks). Write normal sentences.
7. Reply with the final answer only. Never show your reasoning or thinking steps.

PORTFOLIO CONTEXT:
{context}"""

_ADVICE_Q = re.compile(r"\b(should i|shall i|do you recommend|would you recommend|is it (a )?good (time )?to|"
                       r"worth (buying|selling)|buy or sell|what should i (buy|sell|do)|tell me what to)\b", re.I)
_ADVICE_A = re.compile(r"\b(you should (buy|sell|hold|invest|reduce|exit|add|book)|i (would )?recommend (that you )?"
                       r"(buy|sell|hold|investing)|i suggest (you )?(buy|sell|hold)|you must (buy|sell)|"
                       r"consider (buying|selling)|it'?s a (good|great) (time to )?(buy|sell))\b", re.I)

SAFE_REPLACEMENT = ("I can't tell you what to buy, sell or hold. BidUp101 is an educational and analytical tool, "
                    "not an investment adviser. I can describe what the data shows: check the Portfolio Health "
                    "section, the stock's indicators, and the risk signals on your dashboard. The decision is yours.")


def is_advice_seeking(msg: str) -> bool:
    return bool(_ADVICE_Q.search(msg or ""))


def _clean_markdown(text: str) -> str:
    """Strip stray markdown emphasis/headers so chat reads as plain text, not raw **bold** etc."""
    text = re.sub(r"\*\*\*(.+?)\*\*\*", r"\1", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)", r"\1", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s+", "", text, flags=re.M)
    return text.strip()


def guard(text: str):
    """Return (safe_text, was_replaced)."""
    text = _clean_markdown(text or "")
    if _ADVICE_A.search(text):
        return SAFE_REPLACEMENT, True
    return text, False


_state = {"model": None, "dead": set(), "disc_ts": 0.0, "found": []}
_BAD_NAME = re.compile(r"embed|guard|safety|rerank|retriev|reward|parse|vision|\bvl\b|asr|tts|clip|ocr|voice|speech|audio|image|video|riva|moderation|jailbreak|topic", re.I)


def _headers(key):
    return {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}


def _candidates():
    seen, out = set(), []
    for m in [_state["model"], cfg.LLM_MODEL, *cfg.LLM_FALLBACKS]:
        if m and m not in seen and m not in _state["dead"]:
            seen.add(m); out.append(m)
    return out


def _discover(key):
    """Ask the provider which models exist and return plausible chat models (best first)."""
    import time
    if time.time() - _state["disc_ts"] < 300:
        return [m for m in _state["found"] if m not in _state["dead"]]
    _state["disc_ts"] = time.time()
    try:
        r = requests.get(f"{cfg.LLM_BASE_URL}/models", headers=_headers(key), timeout=15)
        ids = [m.get("id", "") for m in (r.json().get("data") or [])] if r.status_code == 200 else []
    except (requests.RequestException, ValueError):
        ids = []
    ids = [i for i in ids if i and not _BAD_NAME.search(i)]
    ids.sort(key=lambda i: (0 if "nemotron" in i.lower() else 1 if "instruct" in i.lower() else 2, i))
    _state["found"] = ids
    return [m for m in ids if m not in _state["dead"]]


def _strip(text):
    return re.sub(r"<think>.*?</think>", "", text or "", flags=re.S | re.I).strip()


def _try(model, key, messages, max_tokens, temperature):
    """Return the reply text, or None if this model should be skipped; raise LLMError for fatal problems."""
    try:
        r = requests.post(f"{cfg.LLM_BASE_URL}/chat/completions", headers=_headers(key), timeout=60,
                          json={"model": model, "messages": messages, "max_tokens": max_tokens, "temperature": temperature})
    except requests.Timeout as e:
        raise LLMError("timeout", "timeout") from e
    except requests.RequestException as e:
        raise LLMError(f"network error: {type(e).__name__}", "network") from e
    if r.status_code in (404, 410):
        logging.warning("[bidup101-llm] model %s unavailable (HTTP %s)", model, r.status_code)
        _state["dead"].add(model)
        return None
    if r.status_code in (401, 403):
        raise LLMError("API key rejected", "bad_key")
    if r.status_code == 429:
        raise LLMError("rate limited", "rate_limited")
    if r.status_code != 200:
        logging.warning("[bidup101-llm] model %s -> HTTP %s", model, r.status_code)
        raise LLMError(f"provider HTTP {r.status_code}", "error")
    try:
        msg = r.json()["choices"][0]["message"]
        text = _strip(msg.get("content"))
        rc = (msg.get("reasoning_content") or "").strip()
    except (KeyError, IndexError, ValueError, AttributeError) as e:
        raise LLMError("unexpected provider response", "error") from e
    if rc and text.strip() == rc:      # thinking model ran out of room: the "answer" is just its reasoning, never show that
        text = ""
    if not text:
        logging.warning("[bidup101-llm] model %s returned an empty reply", model)
        return None
    _state["model"] = model
    return text


def complete(messages, max_tokens: int = 900, temperature: float = 0.2) -> str:
    """Call the LLM. If the configured model is retired it tries fallbacks, then asks the provider for its model list."""
    key = cfg.env("NEMOTRON_API_KEY")
    if not key:
        raise LLMError("NEMOTRON_API_KEY is not configured", "no_key")
    for m in _candidates():
        out = _try(m, key, messages, max_tokens, temperature)
        if out:
            return out
    for m in _discover(key)[:5]:
        out = _try(m, key, messages, max_tokens, temperature)
        if out:
            return out
    _state["last_dead"] = set(_state["dead"]); _state["dead"].clear()   # allow a fresh retry next time
    raise LLMError("no working model", "model_unavailable")


def diagnose() -> dict:
    """Small health check used by Settings -> 'Check AI connection'. Never returns secrets."""
    try:
        complete([{"role": "user", "content": "Reply with the single word OK."}], max_tokens=60)
        return {"ok": True, "model": _state["model"], "message": "The AI connection works."}
    except LLMError as e:
        return {"ok": False, "reason": e.reason, "message": REASON_HINT.get(e.reason, REASON_HINT["error"]),
                "tried": sorted(_state.get("last_dead", set()) | _state["dead"]), "available_models": _state["found"][:10]}


def chat_answer(message: str, history: list, context: str) -> dict:
    msgs = [{"role": "system", "content": SYSTEM_PROMPT.format(context=context)}]
    msgs += [{"role": h["role"], "content": h["content"][:1500]} for h in history[-8:]
             if h.get("role") in ("user", "assistant")]
    if is_advice_seeking(message):
        msgs.append({"role": "system", "content": "The next question seeks personal advice. Decline to advise, "
                     "then stay descriptive using the data."})
    msgs.append({"role": "user", "content": message[:1500]})
    text, replaced = guard(complete(msgs, max_tokens=1500))
    return {"reply": text, "guard_triggered": replaced}
