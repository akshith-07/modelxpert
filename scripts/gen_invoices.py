"""Generate synthetic Indian GST invoices as PDFs plus verified ground truth (no real company data).

Three layouts (classic table, compact receipt, two-column with CGST/SGST split), optional freight, noisy
extras (purchase-order numbers, notes, bank details) and a complexity label. Writes:
  seed/invoices/files/INV-xxxx.pdf
  seed/invoices/labels.jsonl  ({"file", "id", "expected_output", "metadata"})

Run from apps/api (needs PyMuPDF):  uv run python ../../scripts/gen_invoices.py --n 120
"""

from __future__ import annotations

import argparse
import json
import random
import string
from datetime import date, timedelta
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
CHARS = string.digits + string.ascii_uppercase
STATES = {"27": "Maharashtra", "29": "Karnataka", "33": "Tamil Nadu", "07": "Delhi", "24": "Gujarat", "32": "Kerala"}
VENDORS = ["Sharma Logistics Pvt Ltd", "Nova Components LLP", "Greenleaf Office Supplies", "Kaveri Textiles", "Apex Cloud Services",
           "Bluewave Packaging", "Sunrise Electricals", "Orbit Print House", "Malabar Spices Export", "Vertex Engineering Works"]
ITEMS = [("Corrugated boxes (pack of 50)", 1250), ("Laser printer toner", 3400), ("Cloud hosting - monthly", 8999),
         ("Cotton fabric (per metre)", 180), ("LED panel 2x2", 1450), ("Office chairs", 5600), ("Copper wire 1.5mm (coil)", 2100),
         ("A4 paper ream", 290), ("Industrial fasteners (box)", 760), ("Black pepper (kg)", 640)]


def gstin_checksum(first14: str) -> str:
    total = 0
    for i, ch in enumerate(first14):
        v = CHARS.index(ch) * (1 if i % 2 == 0 else 2)
        total += v // 36 + v % 36
    return CHARS[(36 - total % 36) % 36]


def make_gstin(rng: random.Random, state: str) -> str:
    pan = "".join(rng.choices(string.ascii_uppercase, k=5)) + "".join(rng.choices(string.digits, k=4)) + rng.choice(string.ascii_uppercase)
    first14 = state + pan + rng.choice("123456789") + "Z"
    return first14 + gstin_checksum(first14)


def money(v: float) -> str:
    return f"{v:,.2f}"


def build(rng: random.Random, idx: int) -> tuple[dict, list[tuple[str, int, float]], dict]:
    state = rng.choice(list(STATES))
    vendor = rng.choice(VENDORS)
    n_items = rng.randint(1, 5)
    lines = []
    for item, base in rng.sample(ITEMS, n_items):
        qty = rng.randint(1, 20)
        price = round(base * rng.uniform(0.85, 1.2), 2)
        lines.append((item, qty, price))
    subtotal = round(sum(q * p for _, q, p in lines), 2)
    rate = rng.choice([5, 12, 18])
    gst = round(subtotal * rate / 100, 2)
    freight = round(rng.choice([0, 0, 150, 250, 400, 650, 1200]) * 1.0, 2)
    total = round(subtotal + gst + freight, 2)
    d = date(2026, 1, 1) + timedelta(days=rng.randint(0, 300))
    truth = {
        "vendor_name": vendor, "invoice_number": f"{vendor.split()[0][:3].upper()}/{d.year}/{rng.randint(100, 9999)}",
        "invoice_date": d.isoformat(), "gstin": make_gstin(rng, state), "subtotal": subtotal, "gst_rate": rate,
        "gst_amount": gst, "freight": freight, "total": total, "currency": "INR",
    }
    layout = rng.choice(["classic", "receipt", "split_tax"])
    noise = rng.random() < 0.35
    complexity = "hard" if (layout == "split_tax" and noise) else "medium" if (layout == "split_tax" or noise) else "easy"
    meta = {"layout": layout, "complexity": complexity, "has_freight": freight > 0, "line_items": n_items, "state": STATES[state]}
    return truth, lines, {**meta, "noise": noise}


def render(path: Path, truth: dict, lines: list, meta: dict, rng: random.Random) -> None:
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    y = 50

    def text(x, s, size=10, bold=False):
        nonlocal y
        page.insert_text((x, y), s, fontsize=size, fontname="hebo" if bold else "helv")

    d = date.fromisoformat(truth["invoice_date"])
    datestr = rng.choice([d.strftime("%d/%m/%Y"), d.strftime("%d %b %Y"), d.isoformat()])
    layout = meta["layout"]
    if layout == "receipt":
        text(50, truth["vendor_name"].upper(), 14, True); y += 18
        text(50, f"GSTIN: {truth['gstin']}"); y += 14
        text(50, f"Bill No {truth['invoice_number']}   Dt {datestr}"); y += 24
        for item, q, p in lines:
            text(50, f"{item[:34]:<34} {q:>3} x {money(p):>10} = {money(q * p):>12}", 9); y += 13
        y += 10
        text(50, f"Taxable value           Rs {money(truth['subtotal'])}"); y += 14
        text(50, f"GST @ {truth['gst_rate']}%              Rs {money(truth['gst_amount'])}"); y += 14
        if truth["freight"]:
            text(50, f"Delivery charges        Rs {money(truth['freight'])}"); y += 14
        text(50, f"NET PAYABLE             Rs {money(truth['total'])}", 11, True); y += 20
    else:
        text(50, "TAX INVOICE", 16, True); y += 24
        text(50, truth["vendor_name"], 12, True); y += 15
        text(50, f"GSTIN/UIN: {truth['gstin']}   State: {meta['state']}"); y += 15
        text(330, f"Invoice No.: {truth['invoice_number']}"); y += 14
        text(330, f"Invoice Date: {datestr}"); y += 14
        if meta["noise"]:
            text(330, f"PO Ref: PO-{rng.randint(10000, 99999)}  |  Due: 30 days"); y += 14
        y += 12
        text(50, "Description", 10, True); text(330, "Qty", 10, True); text(380, "Rate", 10, True); text(470, "Amount", 10, True); y += 14
        for item, q, p in lines:
            text(50, item); text(330, str(q)); text(380, money(p)); text(470, money(q * p)); y += 13
        y += 14
        text(380, "Sub Total"); text(470, money(truth["subtotal"])); y += 14
        if layout == "split_tax":
            half = truth["gst_amount"] / 2
            text(380, f"CGST {truth['gst_rate'] / 2:g}%"); text(470, money(half)); y += 14
            text(380, f"SGST {truth['gst_rate'] / 2:g}%"); text(470, money(truth["gst_amount"] - half)); y += 14
        else:
            text(380, f"IGST {truth['gst_rate']}%"); text(470, money(truth["gst_amount"])); y += 14
        if truth["freight"]:
            text(380, "Freight"); text(470, money(truth["freight"])); y += 14
        text(380, "Grand Total", 11, True); text(470, f"INR {money(truth['total'])}", 11, True); y += 24
    if meta["noise"]:
        text(50, f"Bank: HDFC A/c XXXX{rng.randint(1000, 9999)}  IFSC HDFC000{rng.randint(1000, 9999)}", 8); y += 12
        text(50, f"Previous balance carried forward: Rs {money(rng.choice([0, 1200, 3450.5]))} (not included above)", 8); y += 12
        text(50, "Subject to local jurisdiction. E&OE.", 8)
    doc.save(path)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=120)
    ap.add_argument("--seed", type=int, default=11)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    out = ROOT / "seed" / "invoices"
    files = out / "files"
    files.mkdir(parents=True, exist_ok=True)
    labels = []
    for i in range(1, a.n + 1):
        truth, lines, meta = build(rng, i)
        name = f"INV-{i:04d}.pdf"
        render(files / name, truth, lines, meta, rng)
        labels.append({"file": name, "id": f"INV-{i:04d}", "expected_output": truth,
                       "metadata": {k: v for k, v in meta.items() if k != "noise"} | {"noisy": meta["noise"]}})
    (out / "labels.jsonl").write_text("\n".join(json.dumps(x) for x in labels) + "\n")
    from collections import Counter

    print(f"wrote {len(labels)} invoices; complexity {Counter(x['metadata']['complexity'] for x in labels)}")


if __name__ == "__main__":
    main()
