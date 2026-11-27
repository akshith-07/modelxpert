"""Generate a synthetic customer-support ticket routing dataset (no real customer data).

Each ticket has a verified routing label (expected_output) and metadata used by ModelXpert's balance
checks and category-level results: category, complexity (easy|medium|hard), channel, has_typos.
Hard tickets mention several topics, bury the real request, use sarcasm or are vague.

Usage: python3 scripts/gen_support_tickets.py --n 400 --out seed/support_tickets/tickets.jsonl
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

LABELS = ["billing", "technical_issue", "account_access", "shipping", "refund_request", "feature_request",
          "cancellation", "general_inquiry"]

PRODUCTS = ["Pro plan", "Team plan", "mobile app", "desktop app", "smart thermostat", "wireless earbuds", "standing desk",
            "API", "analytics dashboard", "invoice module", "coffee grinder", "fitness tracker"]
NAMES = ["Priya", "Daniel", "Aisha", "Marco", "Chen", "Fatima", "Lukas", "Sofia", "Ravi", "Emma", "Kenji", "Olu"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October"]

EASY = {
    "billing": ["I was charged twice for my {product} this month. Can you check invoice #{num}?",
                "My card was billed ${amt} but my {product} should cost less. Why is the amount different?",
                "Please send me a copy of the invoice for {month}. Our accounts team needs it."],
    "technical_issue": ["The {product} crashes every time I open the settings page.",
                        "Getting error code E{num} when I try to sync the {product}.",
                        "The {product} stopped connecting to Wi-Fi after the latest update."],
    "account_access": ["I can't log in. The password reset email never arrives.",
                       "My account is locked after too many login attempts. Please unlock it.",
                       "Two-factor codes are not working, I can't get into my account."],
    "shipping": ["Where is my order #{num}? Tracking hasn't updated in five days.",
                 "My {product} was delivered to the wrong address.",
                 "Can I change the delivery address for order #{num} before it ships?"],
    "refund_request": ["The {product} arrived broken. I want my money back.",
                       "Please refund order #{num}, I returned it two weeks ago.",
                       "I'd like a refund for the {product}, it doesn't do what was advertised."],
    "feature_request": ["It would be great if the {product} had a dark mode.",
                        "Could you add CSV export to the {product}?",
                        "Please add support for multiple users on the {product}."],
    "cancellation": ["Please cancel my {product} subscription at the end of this billing period.",
                     "I want to close my account and stop all future payments.",
                     "How do I cancel the {product}? I don't need it anymore."],
    "general_inquiry": ["What are your support hours on weekends?",
                        "Do you offer discounts for non-profit organisations?",
                        "Is the {product} available in Canada?"],
}

MEDIUM = {
    "billing": ["Hi, {name} here. Our finance team noticed the {product} renewal went up from ${amt} to ${amt2} without notice. "
                "Is that a price change or a mistake? We have not added any seats.",
                "We switched from monthly to annual billing in {month} but we were still charged the monthly fee once. "
                "Can you look into it and correct the balance?"],
    "technical_issue": ["Since Tuesday the {product} has been really slow. Pages take 20+ seconds and sometimes time out. "
                        "Cleared cache, tried another browser, same thing. Account email is the usual one.",
                        "Our integration with the {product} returns 500 errors on about a third of requests since this morning. "
                        "Nothing changed on our side."],
    "account_access": ["New phone, and now the authenticator app has no codes for your service. I still know my password "
                       "but can't get past the 2FA step. How do I recover access?",
                       "My colleague left the company and was the only admin. We can't manage users on the {product} anymore."],
    "shipping": ["Order #{num} shows delivered but nothing arrived. Neighbours don't have it either. What can be done?",
                 "I paid for express shipping on the {product} but it's been 6 days. That's not express."],
    "refund_request": ["Bought the {product} as a gift, the recipient already had one. It's unopened. "
                       "Can I get my money back rather than store credit?",
                       "The {product} worked for a week and then died completely. I'd rather have a refund than a replacement."],
    "feature_request": ["We love the {product} but our team really needs role-based permissions so interns can't delete records. "
                        "Is that on the roadmap?",
                        "Would you consider a webhook when a report finishes? Right now we poll the API every minute."],
    "cancellation": ["We're moving to a different tool next quarter. What's the process to end our {product} contract "
                     "and export our data before access stops?",
                     "Please don't renew our {product} plan in {month}. Confirm in writing please."],
    "general_inquiry": ["Before we buy the {product} for 40 people, can you tell me whether you have a data processing "
                        "agreement and where data is hosted?",
                        "Is there a student version of the {product}, and does it include the same features?"],
}

HARD = {
    "billing": ["Honestly impressed: three different amounts on three invoices for the same {product} plan. "
                "I'm not asking for a refund, I just want someone to explain what we're actually paying for.",
                "The {product} is great and shipping was fast, but the invoice lists a 'service fee' of ${amt} "
                "nobody mentioned. Where does that come from?"],
    "technical_issue": ["I'd normally just cancel at this point, but I'd rather you fix it: the {product} logs me out "
                        "every few minutes and loses unsaved work. Happens on two laptops.",
                        "Not sure who to ask. Billing page loads fine, but the {product} itself shows a blank screen "
                        "after login since the update. Is this a known bug?"],
    "account_access": ["You charged me fine this month, so clearly my account exists, but when I sign in it says "
                       "the email isn't registered. I need to get back in to download my files.",
                       "Can't reach my account since I changed my email address last week; the confirmation link expired "
                       "and the old address no longer works."],
    "shipping": ["Do you even ship? Order #{num} has been 'processing' for 12 days. I'll wait a bit longer, "
                 "just tell me when it will actually leave the warehouse.",
                 "The {product} arrived but the power adapter was missing from the box. I want the missing part sent, "
                 "not a return."],
    "refund_request": ["Cancel? No. I want the ${amt} back for the month your outage made the {product} unusable. "
                       "Keep my subscription running.",
                       "I was billed after I returned the {product}. Not asking about the invoice format, I want that "
                       "charge reversed and the money back on my card."],
    "feature_request": ["Small thing but it drives the team crazy: the {product} doesn't remember our filters between sessions. "
                        "Not a bug exactly, just something it should do.",
                        "If the {product} could import from spreadsheets we'd probably upgrade to the Team plan. "
                        "Any plans for that?"],
    "cancellation": ["The refund for last month isn't important. What matters is that we stop being charged: please end "
                     "the {product} subscription today.",
                     "After the price change we can't justify the {product}. Not a technical problem, it works fine. "
                     "Please close the account."],
    "general_inquiry": ["Quick question before I file anything: does the {product} warranty cover accidental damage, "
                        "or only manufacturing defects?",
                        "Not a complaint! Just curious whether you have a public status page I can check before contacting support."],
}

TYPOS = {"the": "teh", "receive": "recieve", "account": "acount", "please": "plz", "because": "becuase", "working": "workin"}


def typo(text: str, rng: random.Random) -> str:
    for a, b in TYPOS.items():
        if a in text and rng.random() < 0.5:
            text = text.replace(a, b, 1)
    return text


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=400)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="seed/support_tickets/tickets.jsonl")
    a = ap.parse_args()
    rng = random.Random(a.seed)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    rows = []
    seen = set()
    i = 0
    while len(rows) < a.n:
        i += 1
        label = LABELS[len(rows) % len(LABELS)]
        complexity = rng.choices(["easy", "medium", "hard"], weights=[0.4, 0.35, 0.25])[0]
        bank = {"easy": EASY, "medium": MEDIUM, "hard": HARD}[complexity][label]
        text = rng.choice(bank).format(product=rng.choice(PRODUCTS), num=rng.randint(10000, 99999),
                                       amt=rng.choice([19, 29, 49, 99, 149]), amt2=rng.choice([39, 59, 129, 199]),
                                       month=rng.choice(MONTHS), name=rng.choice(NAMES))
        has_typos = rng.random() < 0.2
        if has_typos:
            text = typo(text, rng)
        greeting = rng.choice(["", "Hi, ", "Hello team, ", "Hey, ", "Good morning. "])
        sign = rng.choice(["", f" Thanks, {rng.choice(NAMES)}", " Regards", " Thank you!"])
        body = f"{greeting}{text}{sign}".strip()
        if body in seen:
            continue
        seen.add(body)
        rows.append({
            "id": f"T{len(rows) + 1:04d}",
            "input": {"type": "text", "text": body},
            "expected_output": label,
            "metadata": {"category": label, "complexity": complexity,
                         "channel": rng.choice(["email", "chat", "web_form"]), "has_typos": has_typos},
        })
    out.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    from collections import Counter

    print(f"wrote {len(rows)} tickets to {out}")
    print("complexity", Counter(r["metadata"]["complexity"] for r in rows))


if __name__ == "__main__":
    main()
