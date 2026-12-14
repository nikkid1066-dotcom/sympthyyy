# AI moderation with Unsloth (optional)

Every comment is always screened by the built-in rules (`src/moderation/rules.js`).
You can add a second, smarter check: a small moderation model that you fine-tune
and run yourself with [Unsloth](https://github.com/unslothai/unsloth). Comments
never leave your machine, and the model can only hold comments for review; it
can never publish something the rules held.

## 1. Fine-tune the model (needs an NVIDIA/AMD GPU, or a free Google Colab T4)

```bash
pip install unsloth
cd moderation
python train_moderator.py --data data/seed.jsonl --out sympathy-moderator
```

`data/seed.jsonl` has a small starter set. A good model needs a few hundred
examples or more. Once the site has been live for a while, add your own
moderators' decisions:

```bash
node moderation/export_decisions.js > moderation/data/decisions.jsonl
python moderation/train_moderator.py --data moderation/data/seed.jsonl moderation/data/decisions.jsonl
```

Other base models work too, e.g. `--base unsloth/Qwen3-1.7B` or `--base unsloth/gemma-3-1b-it`.
The script prints how often the model agrees with people on held-out examples,
and saves a GGUF file in `sympathy-moderator/`.

## 2. Serve it

Open the GGUF in **Unsloth Desktop** (or run `unsloth studio -p 8888`). Unsloth
serves an OpenAI-compatible API at `http://127.0.0.1:8888/v1`. For the site on
Cloudflare, use Unsloth's secure remote access (a Cloudflare HTTPS link) instead,
and add `MODERATION_AI_URL` etc. as variables on the Worker. llama.cpp,
Ollama and LM Studio work the same way.

## 3. Point the site at it

In `.env`:

```
MODERATION_AI_URL=http://127.0.0.1:8888/v1
MODERATION_AI_MODEL=sympathy-moderator
# MODERATION_AI_KEY=...            if your server needs an API key
# MODERATION_AI_REQUIRED=1         hold every comment whenever the model is unreachable
```

Restart the site. The admin page shows "rules plus the AI moderation model" when
it is on. AI flags show in the review queue prefixed with "AI:".
