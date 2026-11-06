"""Write data/supply-chain/unit_cost.json as the flat CSV the dashboard's 'spine' dataset reads.

    python supply_chain/export_dashboard_spine.py <out.csv>
"""
import csv, json, sys


def main():
    out = sys.argv[1]
    d = json.load(open("data/supply-chain/unit_cost.json")); c = d["cols"]; D = d["dicts"]
    with open(out, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["period", "cat_segment", "fcst_segment", "type", "series", "item", "units",
                    "freight_out", "ppl", "freight_in", "return_ship", "spine_row"])
        for r in d["rows"]:
            x = dict(zip(c, r))
            w.writerow([D["period"][x["period"]], D["cat"][x["cat"]], D["fcst"][x["fcst"]], D["type"][x["type"]],
                        D["series"][x["series"]], D["item"][x["item"]], x["units"], x["freight_out"], x["ppl"],
                        x["freight_in"], x["return_ship"], x["src_row"]])
    print(len(d["rows"]), "rows ->", out)


if __name__ == "__main__":
    main()
