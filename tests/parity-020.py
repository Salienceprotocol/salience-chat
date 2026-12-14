"""Reference side of the parity test (formula 0.2.1): scores the cases in parity-020-cases.json with the
Python SDK (salience-management) and prints the results as JSON. Run by parity-020.js."""
import json, sys, os
sys.path.insert(0, sys.argv[1])                      # path to salience-management
from salience import params as P
from salience.score import Item, score_items
from salience.select import select

class FixedCos:                                       # embedder that yields the given cosines
    def __init__(self, cos): self.cos = cos
    def embed_query(self, q): return [1.0]
    def embed_documents(self, docs): return [[c] for c in self.cos]

cases = json.load(open(sys.argv[2], encoding="utf8"))
sys.stdout.reconfigure(encoding="utf-8")
out = {"hash": P.params_hash(), "version": P.FORMULA_VERSION, "blob": P.params_blob(),
       "custom_hash": P.params_hash({"relevance": 0.5}, {"m1": 0.1}),
       "params": {"w": P.VALUE_WEIGHTS, "rel": P.RELEVANCE, "hlt": P.HALF_LIFE_TURNS, "hlh": P.HALF_LIFE_HOURS, "floor": P.DECAY_FLOOR,
                  "imp": P.IMPORTANCE_PRIOR, "per": P.PERSISTENCE, "src": P.SOURCE_PRIOR, "sel": P.SELECTION, "risk": P.RISK}, "cases": []}
for c in cases:
    items = [Item(id=i["id"], text=i["text"], role=i.get("role", "user"), kind=i.get("kind"), turn=i.get("turn"), ts=i.get("ts"),
                  meta=i.get("meta", {})) for i in c["items"]]
    emb = FixedCos(c["cos"]) if c.get("cos") else None
    sc = score_items(items, c["task"], now_turn=c.get("now_turn"), now_ts=c.get("now_ts"), embedder=emb)
    sel = select(sc, c["budget"], pin_last=c.get("pin_last", 0))
    out["cases"].append({"scored": [s.to_dict() for s in sc], "kept": sel.kept_ids(), "tokens": sel.tokens,
                         "dropped": [[s.item.id, r] for s, r in sel.dropped]})
print(json.dumps(out))
