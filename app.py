import os
import joblib
import pandas as pd

from flask import Flask, abort, jsonify, request, send_from_directory

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

app = Flask(__name__, static_folder=None)

ALLOWED_EXTENSIONS = {".css", ".js", ".jpg", ".jpeg"}

FEATURE_COLUMNS = [
    # Typing
    "mean_iki", "cv_iki",
    "mean_dwell", "cv_dwell",
    "overlap_rate", "instant_fill_flag",
    # Mouse
    "path_straightness", "mean_speed", "cv_speed",
    "click_offset", "click_duration", "teleport_count",
    # Metadata
    "keystrokes", "mouse_samples", "clicks",
]

model = joblib.load("rf_model.joblib")

# ---------- Labels ---------
META_COLUMNS = ["timestamp", "class", "participant", "attempt", "familiarity", "method", "bot_tier"]
CSV_COLUMNS = META_COLUMNS + FEATURE_COLUMNS


def validate(features):
    # Reject if not a dict of int, float or bool
    if not isinstance(features, dict):
        return False
    for key in FEATURE_COLUMNS:
        value = features.get(key)
        if value is not None and not isinstance(value, (int, float, bool)):
            return False
    return True


def parse_meta(raw):
    cls = raw.get("class")
    participant = raw.get("participant")

    if cls == "human":
        method = raw.get("method")
        familiarity = raw.get("familiarity")
        return {"class": cls, "participant": participant, "familiarity": familiarity,
                "method": method, "bot_tier": "none"}, None

    tier = raw.get("bot_tier")
    return {"class": cls, "participant": participant, "familiarity": "none", "method": "none", "bot_tier": tier}, None


def detect_bot(data):
    # Make decision based on model
    data = pd.DataFrame([data])
    data = data[model.feature_names_in_]
    data['instant_fill_flag'] = data['instant_fill_flag'].astype(str).str.lower().eq('true').astype(int)
    data = data.fillna(-1)

    data_dict = data.iloc[0].to_dict()
    prediction = model.predict(data)

    print(f"\nUser Data: {data_dict}")
    print(f"Predicted Class: {prediction[0]}")

    return prediction[0]


@app.route("/")
def index():
    return send_from_directory(BASE_DIR, "index.html")


@app.route("/<path:filename>")
def assets(filename):
    if os.path.splitext(filename)[1].lower() not in ALLOWED_EXTENSIONS:
        abort(404)
    return send_from_directory(BASE_DIR, filename)


@app.route("/api/submit", methods=["POST"])
def submit():
    data = request.get_json(silent=True)
    if not data or not validate(data.get("features")):
        return jsonify({"error": "invalid payload"}), 400

    meta, error = parse_meta(data.get("meta"))

    # Unlabeled data
    if error:
        return jsonify({"error": error}), 400

    verdict = detect_bot(data["features"])

    return jsonify({"status": "saved", **meta, "verdict": verdict})


if __name__ == "__main__":
    app.run(port=5500)
