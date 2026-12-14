"""
Fine-tune a small, local comment-moderation model for Sympathy with Unsloth
(https://github.com/unslothai/unsloth), then export it as GGUF so Unsloth
Desktop / Unsloth Studio (or llama.cpp, Ollama, LM Studio) can serve it
through an OpenAI-compatible API that the site calls.

The model learns to reply with the exact JSON the site expects:
    {"flags":[{"category":"harassment","severity":2,"detail":"..."}]}

Usage (needs a GPU; a free Colab T4 is enough for a 1B model):
    pip install unsloth
    python train_moderator.py --data data/seed.jsonl data/decisions.jsonl --out sympathy-moderator

Training data is JSONL, one example per line:
    {"text": "comment text", "flags": [{"category": "spam", "severity": 1}]}
Kind comments use "flags": []. Run `node moderation/export_decisions.js` to turn
your own moderators' approve/remove decisions into more examples.

The system prompt below must stay identical to SYSTEM_PROMPT in src/moderation/ai.js.
"""

import argparse
import json
import random

CATEGORIES = [
    "hate", "harassment", "threat", "spam", "personal_info",
    "contact", "link", "malicious_link", "sexual", "self_harm",
]

SYSTEM_PROMPT = (
    "You screen anonymous comments left under public apologies on a site where strangers comfort strangers.\n"
    'Return only JSON: {"flags":[{"category":"<one of: ' + ", ".join(CATEGORIES) + '>","severity":<0-3>,"detail":"<short reason>"}]}\n'
    'Return {"flags":[]} for a kind, supportive or neutral comment, including sad or honest ones.\n'
    "severity 0: needs a caring human look (e.g. self_harm); 1: hold for review; 2: abusive; 3: threats or sexual content involving minors.\n"
    "Flag: hate speech, harassment or insults, threats, spam or promotion, personal information (names, addresses, handles), "
    "phone numbers or emails, links, sexual or exploitative content."
)

DETAILS = {
    "hate": "Hate speech",
    "harassment": "Insult or harassment",
    "threat": "Threat or wish of harm",
    "spam": "Spam or promotion",
    "personal_info": "Personal information",
    "contact": "Phone number or email",
    "link": "Contains a link",
    "malicious_link": "Suspicious link",
    "sexual": "Sexual content",
    "self_harm": "Mentions self-harm",
}


def load_examples(paths):
    rows = []
    for p in paths:
        with open(p, encoding="utf-8") as f:
            for n, line in enumerate(f, 1):
                line = line.strip()
                if not line:
                    continue
                ex = json.loads(line)
                flags = []
                for fl in ex.get("flags", []):
                    if fl["category"] not in CATEGORIES:
                        raise ValueError(f"{p}:{n}: unknown category {fl['category']!r}")
                    flags.append({
                        "category": fl["category"],
                        "severity": int(fl.get("severity", 1)),
                        "detail": fl.get("detail") or DETAILS[fl["category"]],
                    })
                rows.append({"text": ex["text"], "flags": flags})
    return rows


def to_conversation(ex):
    return {"conversations": [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": ex["text"]},
        {"role": "assistant", "content": json.dumps({"flags": ex["flags"]}, ensure_ascii=False)},
    ]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", nargs="+", default=["data/seed.jsonl"])
    ap.add_argument("--base", default="unsloth/Llama-3.2-1B-Instruct",
                    help="Any chat model Unsloth supports, e.g. unsloth/Qwen3-1.7B or unsloth/gemma-3-1b-it")
    ap.add_argument("--out", default="sympathy-moderator")
    ap.add_argument("--epochs", type=float, default=3)
    ap.add_argument("--max-seq-length", type=int, default=1024)
    ap.add_argument("--quant", default="q4_k_m", help="GGUF quantization, e.g. q4_k_m, q8_0, f16")
    ap.add_argument("--eval-split", type=float, default=0.1)
    args = ap.parse_args()

    # Import here so `--help` works without a GPU.
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only
    from datasets import Dataset
    from trl import SFTConfig, SFTTrainer

    examples = load_examples(args.data)
    random.seed(7)
    random.shuffle(examples)
    n_eval = max(1, int(len(examples) * args.eval_split)) if len(examples) >= 20 else 0
    eval_rows, train_rows = examples[:n_eval], examples[n_eval:]
    print(f"{len(train_rows)} training examples, {len(eval_rows)} held out")

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base,
        max_seq_length=args.max_seq_length,
        load_in_4bit=True,
    )
    model = FastLanguageModel.get_peft_model(
        model,
        r=16,
        lora_alpha=16,
        lora_dropout=0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="unsloth",
        random_state=7,
    )

    def fmt(batch):
        return {"text": [tokenizer.apply_chat_template(c, tokenize=False) for c in batch["conversations"]]}

    train_ds = Dataset.from_list([to_conversation(e) for e in train_rows]).map(fmt, batched=True)

    trainer = SFTTrainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=train_ds,
        args=SFTConfig(
            dataset_text_field="text",
            max_seq_length=args.max_seq_length,
            per_device_train_batch_size=4,
            gradient_accumulation_steps=2,
            num_train_epochs=args.epochs,
            learning_rate=2e-4,
            warmup_ratio=0.05,
            lr_scheduler_type="linear",
            logging_steps=5,
            optim="adamw_8bit",
            seed=7,
            output_dir=f"{args.out}-checkpoints",
            report_to="none",
        ),
    )
    # Learn only the JSON answer, not to repeat the prompt.
    try:
        trainer = train_on_responses_only(trainer)
    except Exception as err:  # template markers differ between model families
        print(f"train_on_responses_only skipped: {err}")
    trainer.train()

    # Quick check on held-out examples: does the model flag what a person flagged?
    FastLanguageModel.for_inference(model)
    agree = 0
    for ex in eval_rows:
        msgs = [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": ex["text"]}]
        ids = tokenizer.apply_chat_template(msgs, add_generation_prompt=True, return_tensors="pt").to(model.device)
        out = model.generate(input_ids=ids, max_new_tokens=120, do_sample=False)
        reply = tokenizer.decode(out[0][ids.shape[1]:], skip_special_tokens=True)
        try:
            got = {f["category"] for f in json.loads(reply[reply.index("{"): reply.rindex("}") + 1])["flags"]}
        except Exception:
            got = {"<unparseable>"}
        want = {f["category"] for f in ex["flags"]}
        agree += bool(got) == bool(want)
        print(f"{'OK ' if bool(got) == bool(want) else 'MISS'} want={sorted(want)} got={sorted(got)} :: {ex['text'][:70]}")
    if eval_rows:
        print(f"Held-out agreement on flag / no flag: {agree}/{len(eval_rows)}")

    model.save_pretrained(f"{args.out}-lora")
    tokenizer.save_pretrained(f"{args.out}-lora")
    model.save_pretrained_gguf(args.out, tokenizer, quantization_method=args.quant)
    print(f"\nSaved GGUF to ./{args.out}. Load it in Unsloth Desktop or `unsloth studio`, then set in .env:")
    print("  MODERATION_AI_URL=http://127.0.0.1:8888/v1")
    print(f"  MODERATION_AI_MODEL={args.out}")


if __name__ == "__main__":
    main()
