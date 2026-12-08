"""Build frozen test expectations from a read-only public catalogue export."""
import argparse, collections, hashlib, json, random, re
from pathlib import Path

arg = argparse.ArgumentParser()
arg.add_argument("output", type=Path)
arg.add_argument("snapshot", type=Path, nargs="+")
arg.add_argument("--reviews", type=Path, required=True)
args = arg.parse_args()
if args.output.exists():
    raise SystemExit("Case manifest already exists")
rows = sorted((json.loads(line) for source in args.snapshot for line in source.open()), key=lambda row: row["_id"])
rng = random.Random(7097)
rng.shuffle(rows)
by_title = collections.defaultdict(list)
models = collections.defaultdict(list)
sku = collections.defaultdict(list)
for p in rows:
    for title in {p.get("name", "").strip().casefold(), p.get("nameAr", "").strip().casefold()} - {""}:
        by_title[title].append(p["_id"])
    if p.get("sku"):
        sku[p["sku"].strip().casefold()].append(p["_id"])
    for attribute in p.get("attributes") or []:
        if attribute.get("name", "").strip().casefold() in {"model", "model number", "manufacturer model", "رقم الموديل", "الموديل", "موديل"}:
            m = attribute.get("value", "").strip()
            if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/-]{1,60}", m) and re.search(r"\d", m):
                models[m.casefold()].append(p["_id"])
taxonomy = {
    "IP Cameras": ("كاميرا مراقبة", "كاميرا اي بي", "ip camera"),
    "Analog HD Cameras": ("كاميرا انالوج", "كاميرا مراقبة انالوج", "analog camera"),
    "Wi-Fi & Cloud Cameras": ("كاميرا واي فاي", "كاميرا لاسلكية", "wifi camera"),
    "NVR Recorders": ("جهاز تسجيل ان في ار", "ريكوردر شبكي", "nvr"),
    "DVR Recorders": ("جهاز تسجيل دي في ار", "ريكوردر انالوج", "dvr"),
    "PoE Switches": ("سويتش poe", "سوتش تغذية شبكة", "poe switch"),
    "Wi-Fi Routers": ("راوتر", "روتر واي فاي", "router"),
    "Network Cables": ("كابل شبكة", "سلك نت", "network cable"),
    "Gaming Laptops": ("لابتوب للجيمز", "لاب توب جيمينج", "gaming laptop"),
    "Business Laptops": ("لابتوب شغل", "لاب توب للمكتب", "business laptop"),
    "Motherboards": ("لوحة أم", "ماذربورد", "motherboard"),
    "Processors (CPU)": ("معالج كمبيوتر", "بروسيسور", "cpu"),
    "Power Supplies (PSU)": ("باور سبلاي كمبيوتر", "مزود طاقة", "pc power supply"),
    "Memory (RAM)": ("رام كمبيوتر", "رامات", "pc ram"),
    "Access Points & Range Extenders": ("أكسس بوينت", "نقطة وصول", "access point"),
    "Graphics Cards (GPU)": ("كارت شاشة", "كارت جرافيك", "gpu graphics card"),
    "Monitors": ("شاشة كمبيوتر", "مونيتور", "computer monitor"),
    "Video Intercom": ("إنتركم", "انتركم فيديو", "video intercom"),
    "Access Control": ("اكسس كنترول", "تحكم دخول", "access control"),
    "Surveillance Hard Drives": ("هارد مراقبة", "هارد ريكوردر", "surveillance hard drive"),
    "Cables & Adapters": ("كابل محول", "وصلة تحويل", "cable adapter"),
    "Rechargeable Batteries": ("بطارية قابلة للشحن", "بطارية شحن", "rechargeable battery"),
}
def category(p): return (p.get("category") or {}).get("name", "")
def cid(p): return (p.get("category") or {}).get("_id")
def kind(p): return taxonomy.get(category(p), (p["category"].get("nameAr") or category(p), category(p), category(p)))
def query_model(p):
    return next((m for m in re.findall(r"\b[A-Z0-9][A-Z0-9./-]{3,30}\b", p["name"], re.I)
                 if "-" in m and re.search(r"[A-Z]", m, re.I) and re.search(r"\d", m)), None)
cases = []
seen = set()
def append(group, q, p=None, expected=None, filters=None, intent=None):
    signature = (q.casefold(), json.dumps(filters or {}, sort_keys=True))
    if signature in seen or not q.strip():
        return False
    seen.add(signature)
    cases.append({"group": group, "q": q, "category": category(p) if p else "", "intent": intent or group,
                  "params": filters or {}, "expected": expected or {"kind": "unknown"}})
    return True
def fill(group, count, source, callback):
    start = len(cases)
    for i, p in enumerate(source):
        data = callback(p, i)
        if data:
            append(group, **data)
        if len(cases) - start == count:
            break
    if len(cases) - start != count:
        raise ValueError((group, len(cases) - start, count))

for model, ids in list(models.items())[:250]:
    append("identity", "model " + model, expected={"kind":"identity","ids":sorted(set(ids))}, intent="model")
fill("identity", 2000-len(cases), rows, lambda p,i: dict(q="sku "+p["sku"], p=p,
    expected={"kind":"identity","ids":sku[p["sku"].strip().casefold()]}, intent="sku") if p.get("sku") else None)
for key, count in [("nameAr",1200),("name",800)]:
    fill("arabic_title" if key=="nameAr" else "english_title",count,rows,lambda p,i:
        dict(q=t,p=p,expected={"kind":"identity","ids":by_title[t.casefold()]})
        if (t:=p.get(key,"").strip()) and 6<=len(t)<=220 else None)

priced=[p for p in rows if cid(p) and isinstance(p.get("price"),(float,int)) and p["price"]>0]
def shop(p,i,natural=False):
    label=kind(p)[i%3]
    ceiling=round(p["price"]*(1.13+(i%13)/20))+1
    patterns = [f"عايز {label} للبيت", f"محتاج {label} للشغل", f"بدور على {label} للاستعمال اليومي",
                f"عايز {label} للمحل", f"عايز أشتري {label} للتركيب", f"محتاج {label} للاستخدام الشخصي"]
    q=(patterns[i%len(patterns)] if natural else f"{['عايز','محتاج','بدور على','عاوز'][i%4]} {label}")+f" في حدود {ceiling} جنيه"
    return dict(q=q,p=p,expected={"kind":"category","category":cid(p),"maxPrice":ceiling})
fill("dialect",1000,priced,shop)
fill("use_case",800,reversed(priced),lambda p,i:shop(p,i,True))

def typo(p,i):
    t=p["name"].strip()
    m=re.search(r"\b[a-zA-Z]{5,}\b",t)
    if not m or len(t)>130:return
    token=m[0]
    pos=i%(len(token)-2)+1
    changed=token[:pos]+token[pos+1]+token[pos]+token[pos+2:]
    q=t[:m.start()]+changed+t[m.end():]
    if q.casefold() in by_title:return
    return dict(q=q,p=p,expected={"kind":"identity","ids":by_title[t.casefold()]})
fill("typo_alias",800,rows,typo)

review = json.loads(args.reviews.read_text())
official = [a for a in review if "poePorts" in a["specs"]]
for a in official:
    p=next((r for r in rows if r["_id"]==a["productId"]),None)
    if p:
        value=a["specs"]["poePorts"]
        append("specification",f"{value} PoE ports switch {a['model']}",p,{"kind":"official","ids":[p["_id"]],"constraint":{"poePorts":value}})
terms={"IP Cameras":"4 MP outdoor", "Analog HD Cameras":"2 MP audio", "PoE Switches":"8 PoE ports",
       "NVR Recorders":"16 channels", "Rechargeable Batteries":"2100 mAh", "Gaming Laptops":"16 GB RAM",
       "Wi-Fi Routers":"gigabit WiFi"}
used_specs=set()
def technical(p,i):
    m=query_model(p)
    if not m or m.casefold() in used_specs:return
    used_specs.add(m.casefold())
    label=kind(p)[2]
    term=terms.get(category(p),["12 V","1 Gbps","32 GB","256 GB","IP66","2.4GHz","8 ports","60 Hz"][i%8])
    return dict(q=f"{label} model {m} {term}",p=p,expected={"kind":"unknown","constraint":{"technical":term,"model":m}})
fill("specification",1000-sum(c["group"]=="specification" for c in cases),rows,technical)
used_targets=set()
def compatibility(p,i):
    m=query_model(p)
    if not m or m.casefold() in used_targets:return
    used_targets.add(m.casefold())
    names=["NVR","PoE switch","hard drive","power supply","RAM","SFP module","indoor station","access point","motherboard","electric lock"]
    target=names[i%len(names)]
    return dict(q=f"{target} compatible with model {m}",p=p,expected={"kind":"unknown","constraint":{"targetModel":m,"targetCategory":category(p)}})
fill("compatibility",700,rows,compatibility)
def budget(p,i):
    max_price=round(p["price"]*(1.2+i%6/10))+1
    return dict(q=f"{kind(p)[2]} under {max_price} EGP",p=p,expected={"kind":"budget","maxPrice":max_price},filters={"category":cid(p)})
fill("budget",700,priced,budget)
def filter_case(p,i):
    in_stock=p.get("stock",0)>0
    mode=["price_asc","price_desc","relevance"][i%3]
    bounds={"category":cid(p),"maxPrice":round(p["price"]*1.17),"sortBy":mode}
    brand=p.get("brand") or {}
    if i%3==0 and brand.get("_id"):bounds["brand"]=brand["_id"]
    if in_stock:bounds["inStock"]="true"
    return dict(q=kind(p)[2],p=p,expected={"kind":"filter","category":cid(p),"brand":bounds.get("brand"),"maxPrice":bounds["maxPrice"],"stock":in_stock,"sort":mode},filters=bounds)
fill("filter_sort",500,priced,filter_case)
for i,p in enumerate(rows[:500]):
    if i<250:
        append("invalid", f"sku QA-NOT-IN-CATALOGUE-{i:05}",p,{"kind":"empty"},intent="unavailable")
    elif i<400:
        append("invalid", f"محتاج بديل لجهاز {query_model(p) or p['sku']} من غير بيانات رقم {i}",p,{"kind":"unknown"},intent="ambiguous")
    else:
        append("invalid",f"$$ invalid catalogue QA #{i} $$$",p,{"kind":"empty"},intent="invalid")
assert len(cases)==10000, collections.Counter(c["group"] for c in cases)
rng.shuffle(cases)
for n,case in enumerate(cases,1):
    case["id"]=f"P10-{n:05}"
    key=json.dumps([case["q"],case["params"]],ensure_ascii=False,sort_keys=True)
    case["split"]="holdout" if int(hashlib.sha256(key.encode()).hexdigest()[:8],16)%5==0 else "validation"
    case["batch"]=next(i for i,end in enumerate([100,500,2000,5000,10000],1) if n<=end)
with args.output.open("x") as out:
    for case in cases:out.write(json.dumps(case,ensure_ascii=False,separators=(",",":"))+"\n")
print(collections.Counter(c["group"] for c in cases), collections.Counter(c["split"] for c in cases))
