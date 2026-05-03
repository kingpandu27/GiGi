import json
import glob
import os

docs_dir = r"c:\Users\ragha\Desktop\raghu_docs\gigi\apaleo-docs"
files = glob.glob(os.path.join(docs_dir, "*.json"))

output = []
for f in files:
    with open(f, encoding="utf-8") as file:
        data = json.load(file)
        name = os.path.basename(f)
        output.append(f"\n--- {name} ---")
        for path, methods in data.get("paths", {}).items():
            for method, details in methods.items():
                if method in ["get", "post", "put", "patch", "delete"]:
                    summ = details.get("summary", "")
                    output.append(f"{method.upper()} {path} - {summ}")

with open("apaleo_summary.txt", "w", encoding="utf-8") as f:
    f.write("\n".join(output))
