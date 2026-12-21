const form = document.getElementsByTagName("form")[0]

const PAUSE_MS = 1000

// Detect keys only for text-based inputs
const TEXT_FIELD_SELECTOR =
    "input[type=text], input[type=password]"

// ||---------- Counters ----------||
let lastKeydown = null
let keystrokes = 0
let rawKeydowns = 0 // used to check instant-fill
let overlapCount = 0 // Key overlap
let pasteCount = 0
let unkeyedInputs = 0 // Text input w/o keyboard press
let keysSinceLastInput = 0
let composing = false // IME detection

const intervals = []
const dwells = [] // Key hold duration
const heldKeys = new Map() // e.code -> keydown timestamp

// ||---------- Math ----------||
function mean(arr) {
    if (arr.length === 0) {
        return null
    }
    return arr.reduce((a, b) => a + b, 0) / arr.length
}

// Coefficient of variation
function cv(arr) {
    if (arr.length < 2) {
        return null
    }
    const m = mean(arr)
    if (m === 0) {
        return null
    }
    const variance = arr.reduce((sum, x) => sum + (x - m) ** 2, 0) / (arr.length - 1)
    return Math.sqrt(variance) / m
}

// ||---------- Keyboard Feature Extraction ----------||
form.addEventListener("keydown", (e) => {
    rawKeydowns++
    keysSinceLastInput++

    // Including long presses can falsely imply 0 delay
    if (e.repeat) {
        return
    }

    keystrokes++

    // Overlap: keydown occurs when another key is still being pressed
    if (heldKeys.size > 0) {
        overlapCount++
    }
    heldKeys.set(e.code, e.timeStamp)

    // Thinking time doesn't count towards IKI (Arbitrary value chosen: 1s)
    if (lastKeydown !== null) {
        const interval = e.timeStamp - lastKeydown
        if (interval <= PAUSE_MS) {
            intervals.push(interval)
        }
    }
    lastKeydown = e.timeStamp
})

form.addEventListener("keyup", (e) => {
    // Match by e.code using the heldKeys Map
    const down = heldKeys.get(e.code)
    if (down === undefined) {
        return
    }
    dwells.push(e.timeStamp - down)

    // Remove e from the map
    heldKeys.delete(e.code)
})

// Reset variables when changing form fields
// Prevents things like: interval between key presses on 2 fields being counted
form.addEventListener("focusin", () => {
    lastKeydown = null
    heldKeys.clear()
    keysSinceLastInput = 0
})

// ||---------- Paste / instant-fill detection ----------||
form.addEventListener("paste", () => { 
    pasteCount++ 
})

// Detects IME (Ex: Typing Mandarin, JP, Korean, etc)
form.addEventListener("compositionstart", () => { 
    composing = true 
})
form.addEventListener("compositionend", () => { 
    composing = false 
})

form.addEventListener("input", (e) => {
    // Ignore radios & date pickers
    if (!e.target.matches(TEXT_FIELD_SELECTOR)) {
        return
    // Ignore if caused by IME
    } else if (composing || e.inputType === "insertCompositionText") {
        return
    // Ignore pastes
    } else if (e.inputType === "insertFromPaste") {
        return
    }

    // Input detected with no keys pressed
    if (keysSinceLastInput === 0) {
        unkeyedInputs++
    }
    keysSinceLastInput = 0
})

// Detects when text length doesn't match no. of keys pressed
function hasValueMismatch() {
    const autocompleteSlack = 5
    const fields = form.querySelectorAll(TEXT_FIELD_SELECTOR)
    let totalChars = 0
    fields.forEach((f) => { totalChars += f.value.length })
    return totalChars > rawKeydowns + autocompleteSlack
}

// ||---------- Mouse Feature Extraction ----------||
// Values are arbitrary
const SAMPLE_MS = 20 // Mouse pos read every X ms. Arbitrary value above monitor refresh rate
const SEGMENT_GAP_MS = 200 // End of movement is defined as an X ms pause
const MIN_SEGMENT_PX = 50 // Skip movement shorter than X px for straightness calc
const TELEPORT_PX = 300 // Cursor teleport is defined as an X px difference between samples
const MIN_APPROACH_SAMPLES = 3 // Approaching to click an element is defined as a mouse movement that has X+ samples
const MAX_CLICK_MS = 1000 // Clicks longer than X ms instead get defined as drags/presses
const MAX_STEPS = 5000 // Max samples in case for very long sessions
const CLICKABLE_SELECTOR = "button, input, label"

let lastRecorded = -Infinity // Last pos (Before lastSample)
let lastSample = null // {x, y, t}
let segment = [] // Samples of the movement in progress
let cursorLeft = false // If the cursor leaves the window, don't flag the next teleport
let mouseSamples = 0
let samplesSinceClick = 0
let lastClickPos = null
let teleportCount = 0
let clickCount = 0

const stepSpeeds = [] // px/ms between samples from a segment
const straightness = [] // 1 value per segment
const clickOffsets = [] // 0: center of element, 1: corner
const clickDurations = []
const pressStarts = new Map() // pointerId -> pointerdown time

// Detect mouse / scripts that run pointer events
function isMouse(e) {
    return e.pointerType === "mouse" || e.pointerType === ""
}

// End a segment
function endSegment() {
    if (segment.length >= 2) {
        let pathLength = 0
        for (let i = 1; i < segment.length; i++) {
            pathLength += Math.hypot(segment[i].x - segment[i - 1].x, segment[i].y - segment[i - 1].y)
        }
        const first = segment[0]
        const last = segment[segment.length - 1]
        const straightLine = Math.hypot(last.x - first.x, last.y - first.y)
        if (straightLine >= MIN_SEGMENT_PX && pathLength > 0 && straightness.length < MAX_STEPS) {
            straightness.push(straightLine / pathLength)
        }
    }
    segment = []
}

// Process a new sample
function addSample(x, y, t) {
    if (lastSample !== null) {
        const dist = Math.hypot(x - lastSample.x, y - lastSample.y)
        const dt = t - lastSample.t

        if (!cursorLeft && dist > TELEPORT_PX) {
            teleportCount++
        }

        if (cursorLeft || dt > SEGMENT_GAP_MS) {
            endSegment()
        } else if (stepSpeeds.length < MAX_STEPS) {
            stepSpeeds.push(dist / Math.max(dt, 1)) // Min 1 ms to avoid division by 0
        }
    }
    cursorLeft = false
    segment.push({ x, y, t })
    lastSample = { x, y, t }
    mouseSamples++
    samplesSinceClick++
}

// Push new sample to Map
document.addEventListener("pointermove", (e) => {
    if (!isMouse(e)) {
        return
    // Only accept sample if X ms has passed since last sample
    } else if (e.timeStamp - lastRecorded < SAMPLE_MS) {
        return
    }
    lastRecorded = e.timeStamp
    addSample(e.clientX, e.clientY, e.timeStamp)
}, true)

document.documentElement.addEventListener("mouseleave", () => { 
    cursorLeft = true 
})

document.addEventListener("pointerdown", (e) => {
    if (!isMouse(e)) {
        return
    }
    clickCount++
    pressStarts.set(e.pointerId, e.timeStamp)

    // End position is added as the final sample, regardless of sample delay
    if (lastSample === null || Math.hypot(e.clientX - lastSample.x, e.clientY - lastSample.y) > 1) {
        addSample(e.clientX, e.clientY, e.timeStamp)
    }
    endSegment()

    // Detect teleports
    const repeatClick = lastClickPos !== null && Math.hypot(e.clientX - lastClickPos.x, e.clientY - lastClickPos.y) <= 3
    if (samplesSinceClick < MIN_APPROACH_SAMPLES && !repeatClick) {
        teleportCount++
    }
    samplesSinceClick = 0
    lastClickPos = { x: e.clientX, y: e.clientY }

    // Detects accuracy (Distance from click point to center of element)
    const target = e.target.closest ? e.target.closest(CLICKABLE_SELECTOR) : null
    if (target) {
        const r = target.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) {
            const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
            const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
            clickOffsets.push(Math.min(1, Math.hypot(dx, dy) / Math.SQRT2))
        }
    }
}, true)

// Update click duration
document.addEventListener("pointerup", (e) => {
    if (!isMouse(e)) {
        return
    }
    const down = pressStarts.get(e.pointerId)
    if (down === undefined) {
        return
    }
    pressStarts.delete(e.pointerId)
    const duration = e.timeStamp - down
    if (duration <= MAX_CLICK_MS) {
        clickDurations.push(duration)
    }
}, true)

// ||---------- Build Feature vector ----------||
function buildFeatures() {
    endSegment() // Force end
    return {
        mean_iki: mean(intervals),
        cv_iki: cv(intervals),
        mean_dwell: mean(dwells),
        cv_dwell: cv(dwells),
        overlap_rate: keystrokes > 0 ? overlapCount / keystrokes : null,
        instant_fill_flag: pasteCount > 0 || unkeyedInputs > 0 || hasValueMismatch(),

        // No mouse data (keyboard only or touch) --> fields all null
        path_straightness: mean(straightness),
        mean_speed: mean(stepSpeeds),
        cv_speed: cv(stepSpeeds),
        click_offset: mean(clickOffsets),
        click_duration: mean(clickDurations),
        teleport_count: (mouseSamples > 0 || clickCount > 0) ? teleportCount : null,

        // Metadata
        keystrokes: keystrokes,
        mouse_samples: mouseSamples,
        clicks: clickCount
    }
}

// ||---------- Submit to backend ----------||
form.addEventListener("submit", async (e) => {
    e.preventDefault() // Wait for server
    const features = buildFeatures()
    console.log(features)

    // Labels from URL
    //   /?class=human&participant=p[ID_NO]&familiarity=first&method=typed
    //   /?class=human&participant=p[ID_NO]&familiarity=repeat&method=autofill
    //   /?class=bot&participant=b[BOT_ID]&tier=[BOT_TIER]
    const params = new URLSearchParams(location.search)
    const meta = {
        class: params.get("class"),
        participant: params.get("participant"),
        familiarity: params.get("familiarity"),
        method: params.get("method"),
        bot_tier: params.get("tier")
    }

    try {
        const res = await fetch("/api/submit", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ features, meta })
        })
        const result = await res.json()
        if (!res.ok) {
            console.warn("Server refused the session:", result.error)
        }
        else {
            console.log(result)
            alert(`We have detected that you are a... ${result.verdict}`)
        }
    } catch (err) {
        console.error("Request failed:", err)
    }

    alert("thankies")
})
