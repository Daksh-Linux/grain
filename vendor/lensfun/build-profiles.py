"""Extract Grain's radial distortion data from the Lensfun v0.3.4 data/db directory."""
import hashlib
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


def ident(*parts):
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:16]


def aliases(node):
    return list(dict.fromkeys(el.text for el in node.findall("model")
                              if el.text and el.get("lang", "en") == "en"))


def aspect(node):
    parts = (node.findtext("aspect-ratio") or "3:2").split(":")
    return float(parts[0]) / (float(parts[1]) if len(parts) > 1 else 1)


def build(folder):
    cameras, lenses, mounts = {}, {}, {}
    for filename in sorted(folder.glob("*.xml")):
        root = ET.parse(filename).getroot()
        for mount in root.findall("mount"):
            mounts[mount.findtext("name")] = [m.text for m in mount.findall("compat")]
        for camera in root.findall("camera"):
            names, maker, mount = aliases(camera), camera.findtext("maker"), camera.findtext("mount")
            if names and maker and mount:
                cameras[ident(maker, names[0], mount)] = [maker, names, mount, float(camera.findtext("cropfactor"))]
        for lens in root.findall("lens"):
            if lens.findtext("type", "rectilinear") != "rectilinear" or lens.find("center") is not None:
                continue
            names, maker = aliases(lens), lens.findtext("maker")
            if not names or not maker:
                continue
            mounts_used = [el.text for el in lens.findall("mount")]
            crop = float(lens.findtext("cropfactor"))
            samples = []
            for sample in lens.findall("calibration/distortion"):
                model = sample.get("model")
                fields = {"ptlens": ("a", "b", "c"), "poly3": ("k1",), "poly5": ("k1", "k2")}.get(model)
                if fields:
                    samples.append([float(sample.get("focal")), model, *[float(sample.get(f, "0")) for f in fields]])
            if samples:
                tca = []
                for sample in lens.findall("calibration/tca"):
                    model = sample.get("model")
                    if model == "linear":
                        terms = [float(sample.get("kr", "1")), 0, 0, float(sample.get("kb", "1")), 0, 0]
                    elif model == "poly3":
                        terms = [float(sample.get(key, "1" if key.startswith("v") else "0"))
                                 for key in ("vr", "cr", "br", "vb", "cb", "bb")]
                    else:
                        continue
                    tca.append([float(sample.get("focal")), model, *terms])
                key = ident(maker, names[0], ",".join(mounts_used), str(crop), str(aspect(lens)))
                record = [maker, names, mounts_used, crop, aspect(lens), sorted(samples), sorted(tca)]
                if key in lenses and lenses[key] != record:
                    raise ValueError(f"conflicting measurements for {maker} {names[0]}")
                lenses[key] = record
    return {"cameras": cameras, "lenses": lenses, "mounts": mounts}


if __name__ == "__main__":
    data = build(Path(sys.argv[1]))
    path = Path(__file__).with_name("profiles.js")
    notice = "// Lensfun v0.3.4 data adaptation, CC BY-SA 3.0. See NOTICE.txt.\n"
    path.write_bytes((notice + "const GRAIN_PROFILE_DATA = " + json.dumps(data, ensure_ascii=True, separators=(",", ":")) + ";\n").encode())
    print(f"{len(data['cameras'])} camera records, {len(data['lenses'])} rectilinear lens calibrations")
