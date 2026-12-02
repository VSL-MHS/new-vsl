#!/usr/bin/env python3
"""Build one wire-diagram HTML page per database from `pg_dump --schema-only` files.

    python3 docs/db-diagrams/build.py            # every docs/db-schemas/*.sql
    python3 docs/db-diagrams/build.py Nadi.sql   # just one (index.html not rebuilt)

Reads table structure only (CREATE TABLE / PRIMARY KEY / UNIQUE / FOREIGN KEY).
Writes docs/db-diagrams/<db>.html plus index.html linking them all.
An optional docs/db-diagrams/extras/<db>.json adds hand-mapped joins and groups.
"""
import json, re, sys, html
from pathlib import Path
from datetime import date

HERE = Path(__file__).resolve().parent
SCHEMAS = HERE.parent / 'db-schemas'
TEMPLATE = (HERE / 'template.html').read_text()
MIGRATION_BUILT = {'MhsHackathon'}  # rebuilt from code migrations, not read live

TYPE_SHORT = {
    'integer': 'int', 'bigint': 'bigint', 'smallint': 'smallint', 'text': 'text', 'boolean': 'bool',
    'timestamp with time zone': 'timestamptz', 'timestamp without time zone': 'timestamp',
    'time without time zone': 'time', 'double precision': 'float8', 'character varying': 'varchar',
    'jsonb': 'jsonb', 'json': 'json', 'uuid': 'uuid', 'date': 'date', 'numeric': 'numeric', 'bytea': 'bytea', 'real': 'real',
}
IDENT = r'(?:"[^"]+"|[A-Za-z_][\w$]*)'
QNAME = rf'({IDENT}(?:\.{IDENT})?)'


def unq(s):
    return s[1:-1] if s.startswith('"') else s


def split_q(q):
    parts = re.findall(IDENT, q)
    parts = [unq(p) for p in parts]
    return (parts[0], parts[1]) if len(parts) == 2 else ('public', parts[0])


def cols_list(s):
    return [unq(c.strip()) for c in s.split(',')]


def short_type(t):
    t = t.strip()
    base = re.sub(r'\(.*?\)', '', t).strip()
    arr = base.endswith('[]')
    base = base[:-2] if arr else base
    base = base.split('.')[-1].strip('"')
    s = TYPE_SHORT.get(base, base)
    return s + ('[]' if arr else '')


def parse(sql):
    tables, rels, views = {}, [], []
    for m in re.finditer(rf'^CREATE (?:UNLOGGED )?TABLE {QNAME} \((.*?)\n\)(?: PARTITION BY [^;]*)?;', sql, re.S | re.M):
        schema, name = split_q(m.group(1))
        cols = []
        for line in m.group(2).split('\n'):
            line = line.strip().rstrip(',')
            if not line or line.startswith('CONSTRAINT') or line.startswith('--'):
                continue
            cm = re.match(rf'({IDENT})\s+(.+)$', line)
            if not cm:
                continue
            rest = cm.group(2)
            typ = re.split(r'\s+(?:DEFAULT|NOT NULL|NULL|COLLATE|GENERATED|CONSTRAINT|CHECK)\b', rest)[0]
            cols.append({'n': unq(cm.group(1)), 't': short_type(typ), 'null': 'NOT NULL' not in rest, 'pk': False})
        tables[f'{schema}.{name}'] = {'schema': schema, 'name': name, 'cols': cols}
    for m in re.finditer(rf'^ALTER TABLE (?:ONLY )?{QNAME}\s+ADD CONSTRAINT {IDENT} (PRIMARY KEY|UNIQUE|FOREIGN KEY) \(([^)]*)\)(?: REFERENCES {QNAME}\(([^)]*)\))?([^;]*);', sql, re.M):
        schema, name = split_q(m.group(1))
        key = f'{schema}.{name}'
        if key not in tables:
            continue
        kind, cs = m.group(2), cols_list(m.group(3))
        if kind == 'PRIMARY KEY':
            for c in tables[key]['cols']:
                if c['n'] in cs:
                    c['pk'] = True
        elif kind == 'UNIQUE':
            tables[key].setdefault('uniq', []).append(cs)
        else:
            rs, rn = split_q(m.group(4))
            for a, b in zip(cs, cols_list(m.group(5))):
                rels.append({'a': key, 'ac': a, 'b': f'{rs}.{rn}', 'bc': b, 'k': 'fk',
                             'note': 'Foreign key' + (' (on delete cascade)' if 'ON DELETE CASCADE' in m.group(6) else '')})
    for m in re.finditer(rf'^CREATE (?:MATERIALIZED )?VIEW {QNAME}', sql, re.M):
        views.append('.'.join(split_q(m.group(1))))
    return tables, rels, views


def from_probe(j):
    """Structure read live from the catalog (see schema-probe.cjs)."""
    tables, rels = {}, []
    rows = {f"{r['s']}.{r['t']}": int(r['n']) for r in j.get('rows', [])}
    for c in j['cols']:
        k = f"{c['s']}.{c['t']}"
        t = tables.setdefault(k, {'schema': c['s'], 'name': c['t'], 'cols': [], 'rows': rows.get(k)})
        t['cols'].append({'n': c['c'], 't': short_type(c['ty']), 'null': not c['nn'], 'pk': False})
    for co in j['cons']:
        k = f"{co['s']}.{co['t']}"
        if k not in tables:
            continue
        arr = lambda v: [unq(x) for x in v[1:-1].split(',')] if isinstance(v, str) else (v or [])
        cols, co['rcols'] = arr(co.get('cols')), arr(co.get('rcols'))
        if co['k'] == 'p':
            for c in tables[k]['cols']:
                if c['n'] in cols:
                    c['pk'] = True
        elif co['k'] == 'f':
            for a, b in zip(cols, co['rcols'] or []):
                rels.append({'a': k, 'ac': a, 'b': f"{co['rs']}.{co['rt']}", 'bc': b, 'k': 'fk',
                             'note': 'Foreign key' + (' (on delete cascade)' if co.get('del') == 'c' else '')})
    views = [v['t'] if v['s'] == 'public' else f"{v['s']}.{v['t']}" for v in j.get('views', [])]
    return tables, rels, views


def infer(tables, rels):
    """Guess unenforced links from column names: <thing>_id → <thing(s)>.id."""
    have = {(r['a'], r['ac']) for r in rels}
    by_name = {}
    for k, t in tables.items():
        by_name.setdefault(t['name'].lower(), []).append(k)
    out = []
    for k, t in tables.items():
        for c in t['cols']:
            n = c['n']
            if not n.lower().endswith('_id') or (k, n) in have or c['pk']:
                continue
            base = n[:-3].lower()
            cands = [base, base + 's', base + 'es', base[:-1] + 'ies' if base.endswith('y') else None]
            for cand in filter(None, cands):
                targets = by_name.get(cand, [])
                targets = sorted(targets, key=lambda x: 0 if tables[x]['schema'] == t['schema'] else 1)
                fam = lambda t: 'int' if t in ('int', 'bigint', 'smallint') else t
                tgt = next((x for x in targets if x != k and any(cc['n'] == 'id' and fam(cc['t']) == fam(c['t'])
                                                               for cc in tables[x]['cols'])), None)
                if tgt:
                    out.append({'a': k, 'ac': n, 'b': tgt, 'bc': 'id', 'k': 'guess', 'note': 'Guessed from the column name (not enforced)'})
                    break
    return out


def lanes(tables, rels):
    """BFS order from the most-connected table, then fill columns to an even height."""
    adj = {k: set() for k in tables}
    for r in rels:
        if r['a'] in adj and r['b'] in adj and r['a'] != r['b']:
            adj[r['a']].add(r['b']); adj[r['b']].add(r['a'])
    order, seen = [], set()
    for start in sorted(tables, key=lambda k: (-len(adj[k]), tables[k]['schema'], k)):
        if start in seen:
            continue
        q = [start]; seen.add(start)
        while q:
            cur = q.pop(0); order.append(cur)
            for nb in sorted(adj[cur], key=lambda k: -len(adj[k])):
                if nb not in seen:
                    seen.add(nb); q.append(nb)
    h = {k: 34 + 21 * max(1, len(t['cols'])) for k, t in tables.items()}
    n = len(tables)
    L = max(1, min(16, round((sum(h.values()) / 900) ** 0.5 * 2.2))) if n > 1 else 1
    L = min(L, n)
    cap = max(max(h.values(), default=0), sum(h.values()) / L)
    lane, acc = 0, 0
    out = {}
    for k in order:
        if acc and acc + h[k] > cap * 1.08 and lane < L - 1:
            lane, acc = lane + 1, 0
        out[k] = lane
        acc += h[k] + 30
    return out


def build(path):
    db = path.stem
    if path.suffix == '.json':
        probe = json.loads(path.read_text())
        tables, rels, views = from_probe(probe)
        source = probe.get('source', 'live')
    else:
        tables, rels, views = parse(path.read_text(errors='replace'))
        source = 'migrations' if path.stem in MIGRATION_BUILT else 'dump'
    extra_path = HERE / 'extras' / f'{db}.json'
    extra = json.loads(extra_path.read_text()) if extra_path.exists() else {}
    for r in extra.get('rels', []):
        r.setdefault('k', 'logical')
        rels.append(r)
    rels = [r for r in rels if r['a'] in tables and r['b'] in tables]
    for r in rels:
        n = extra.get('fkNotes', {}).get(f"{r['a']}|{r['ac']}")
        if r['k'] == 'fk' and n:
            r['note'] = n
    if extra.get('infer', True):
        rels += infer(tables, rels)
    groups = extra.get('groups', {})  # table key → group label
    lane = lanes(tables, rels)
    for k, t in tables.items():
        t['key'] = k
        t['group'] = groups.get(k) or (t['schema'] if t['schema'] != 'public' else 'public')
        t['lane'] = lane[k]
        t['label'] = t['name'] if t['schema'] == 'public' else k
    data = {
        'db': db, 'built': date.today().strftime('%-d %b %Y'),
        'tables': sorted(tables.values(), key=lambda t: (t['lane'], list(lane).index(t['key']))),
        'rels': rels, 'views': views, 'notes': extra.get('notes', ''),
        'groupOrder': extra.get('groupOrder', []), 'source': source,
    }
    out = TEMPLATE.replace('__DB__', html.escape(db)).replace('/*__DATA__*/null', json.dumps(data, separators=(',', ':')))
    (HERE / f'{db}.html').write_text(out)
    fk = sum(r['k'] == 'fk' for r in rels)
    print(f'{db}: {len(tables)} tables, {sum(len(t["cols"]) for t in tables.values())} columns, '
          f'{fk} FKs, {len(rels) - fk} other links, {len(views)} views -> {db}.html')
    return {'db': db, 'tables': len(tables), 'fk': fk, 'links': len(rels) - fk}


def index(items):
    rows = ''.join(f'<li><a href="{html.escape(i["db"])}.html"><b>{html.escape(i["db"])}</b></a>'
                   f'<span>{i["tables"]} tables · {i["fk"]} foreign keys · {i["links"]} other links</span></li>' for i in items)
    (HERE / 'index.html').write_text(f'''<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Database Diagrams</title>
<style>:root{{--bg:#f2f4f8;--ink:#18202e;--muted:#5b6578;--line:#d6dce6;--card:#fff;--accent:#2f5bd3}}
@media (prefers-color-scheme:dark){{:root{{color-scheme:dark;--bg:#11151d;--ink:#e7ebf3;--muted:#a3adbf;--line:#2f3848;--card:#1a202b;--accent:#7f9cff}}}}
body{{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,sans-serif}}
main{{max-width:760px;margin:0 auto;padding:32px 20px}} h1{{margin:0 0 4px}} p{{color:var(--muted);margin:0 0 20px}}
ul{{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px}}
li{{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 14px;display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline}}
a{{color:var(--accent);text-decoration:none}} a:hover{{text-decoration:underline}} li span{{color:var(--muted);font-size:.86rem}}</style></head>
<body><main><h1>Database Diagrams</h1><p>One wire diagram per database on the MHS Postgres server, built from schema-only dumps.
See also <a href="../mhs-db-server-map.html">the server map</a>.</p><ul>{rows}</ul></main></body></html>''')


if __name__ == '__main__':
    only = set(sys.argv[1:])
    files = {}
    for f in sorted(SCHEMAS.glob('*.json')) + sorted(SCHEMAS.glob('*.sql')):
        files[f.stem] = f  # a .sql dump wins over a .json probe of the same DB
    built = [build(f) for k, f in sorted(files.items(), key=lambda kv: kv[0].lower()) if not only or f.name in only]
    if not only:
        index(built)
