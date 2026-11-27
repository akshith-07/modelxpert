"""Generate synthetic meeting transcripts with known decisions and action items (no real meetings).

expected_output = {"keywords": [...]}: owners, decisions and deadlines a complete summary must mention.
Writes seed/meetings/meetings.jsonl. Usage: python3 scripts/gen_meetings.py --n 60
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PEOPLE = ["Priya", "Daniel", "Aisha", "Marco", "Chen", "Fatima", "Lukas", "Sofia", "Ravi", "Emma"]
TOPICS = [
    ("mobile app release", ["ship version 3.2 on Thursday", "delay the dark mode feature to 3.3"], ["fix the login crash", "update the store screenshots"]),
    ("Q3 marketing budget", ["move 20 percent of spend to webinars", "pause the billboard campaign"], ["draft the webinar calendar", "renegotiate the agency contract"]),
    ("customer churn review", ["offer annual discounts to at-risk accounts", "add an exit survey"], ["pull the churn cohort report", "call the top ten churned customers"]),
    ("data warehouse migration", ["migrate the finance tables first", "freeze schema changes for two weeks"], ["write the rollback plan", "schedule the cutover window"]),
    ("hiring plan", ["open two backend roles", "use a take-home exercise instead of live coding"], ["update the job descriptions", "brief the recruiting agency"]),
    ("support backlog", ["add weekend on-call coverage", "auto-close tickets after 14 days of silence"], ["build the backlog dashboard", "train two new agents"]),
]
SMALLTALK = ["Can everyone hear me?", "Sorry, I was on mute.", "Let's give people one more minute.", "Quick note, the room booking ends at four.",
             "I'll share my screen.", "Coffee machine is fixed, by the way.", "Let's keep this short today."]
DAYS = ["Monday", "Tuesday", "Wednesday", "Friday", "next Tuesday", "end of month"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--seed", type=int, default=5)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    rows = []
    for i in range(1, a.n + 1):
        topic, decisions, actions = rng.choice(TOPICS)
        people = rng.sample(PEOPLE, rng.randint(3, 5))
        complexity = rng.choices(["easy", "medium", "hard"], weights=[0.35, 0.4, 0.25])[0]
        lines = [f"{people[0]}: Thanks for joining. Today we need to settle the {topic}."]
        if complexity != "easy":
            lines += [f"{rng.choice(people)}: {rng.choice(SMALLTALK)}" for _ in range(rng.randint(2, 4))]
        keywords = []
        for d in decisions:
            speaker = rng.choice(people)
            if complexity == "hard":
                lines.append(f"{speaker}: One option is to {d}, but maybe not.")
                lines.append(f"{rng.choice(people)}: I disagree, it feels risky.")
                lines.append(f"{people[0]}: After all that, final decision: we {d}.")
            else:
                lines.append(f"{speaker}: I propose we {d}.")
                lines.append(f"{people[0]}: Agreed, decision made: we {d}.")
            keywords.append(d.split()[0] if len(d.split()) < 2 else " ".join(d.split()[:3]))
        for act in actions:
            owner, day = rng.choice(people[1:]), rng.choice(DAYS)
            lines.append(f"{people[0]}: {owner}, can you {act} by {day}?")
            lines.append(f"{owner}: Yes, I'll {act} by {day}.")
            keywords += [owner, day]
        if complexity == "hard":
            lines.append(f"{rng.choice(people)}: Also, unrelated, the {rng.choice(TOPICS)[0]} discussion is next week, no decisions today.")
        lines.append(f"{people[0]}: Great, thanks everyone.")
        rows.append({"id": f"M{i:03d}", "input": {"type": "text", "text": "\n".join(lines)},
                     "expected_output": {"keywords": sorted(set(keywords))},
                     "metadata": {"topic": topic, "complexity": complexity, "participants": len(people)}})
    out = ROOT / "seed" / "meetings"
    out.mkdir(parents=True, exist_ok=True)
    (out / "meetings.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    print(f"wrote {len(rows)} meetings")


if __name__ == "__main__":
    main()
