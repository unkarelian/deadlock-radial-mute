// ============================================================================
// Deadlock Radial Mute Wheel — Zero-Lag Edition
// Features:
//   - Zero-cost O(1) cached panel lookups + event-driven Tab trigger (0 FPS hit)
//   - Circular Deadlock hero character portraits on every radial slot
//   - Mute Current / Last Speaker + Mute All
//   - Offline Automute List (auto-saves muted players, auto-mutes on match start)
//   - Built-in Export (1-click clipboard) & Import (Merge / Replace) manager
// Loaded via panorama/layout/team_chat_status.vxml_c (coexists with QOLLOCK)
// ============================================================================
(() => {
    "use strict";

    const CONFIG = {
        // Default trigger key: "tab" (unlocks cursor) or "alt"
        TRIGGER_MODE_DEFAULT: "tab",
        // Hold delay (ms) so brief Tab glances don't flash the wheel
        HOLD_DELAY_MS: 110,
        // Idle poll interval (seconds) — only checks 1-6 cached BHasClass booleans!
        IDLE_POLL_SEC: 0.20,
        // Active open poll interval (seconds)
        OPEN_POLL_SEC: 0.18,
        // Cursor sector poll interval (seconds, ONLY used when Release Mode is ON)
        SECTOR_POLL_SEC: 0.06,
        // How often (ms) to rescan match roster / run automute while idle
        ROSTER_SYNC_MS: 3500,
        // How long (ms) a player counts as "Last Speaker"
        LAST_SPEAKER_WINDOW_MS: 12000,
        // Radial wheel layout metrics
        WHEEL_RADIUS_PX: 190,
        SECTOR_DEADZONE_PX: 84,
        // Default modes
        RELEASE_TO_MUTE_DEFAULT: false,
        AUTO_MUTE_ENABLED_DEFAULT: true,
        AUTO_SAVE_MUTES_DEFAULT: true,
        // Static client-side storage.html URL for cross-restart localStorage persistence.
        // Zero database / zero uploads — purely uses Chromium's local on-disk storage.
        STORAGE_URL: "https://unkarelian.github.io/deadlock-radial-mute/storage.html",
        DEBUG: false,
    };

    const OVERLAY_ID = "RM_OverlayRoot";
    const STORE_ATTR = "RM_AUTOMUTE_STORE_V1";
    const STORAGE_PANEL_ID = "RM_LocalStorageBridge";
    const WRITE_CHUNK_SIZE = 1000;

    // Native Deadlock hero ID -> panorama/images/heroes/<icon>_mm_psd.vtex
    const HERO_ID_TO_ICON = {
        1: "inferno",
        2: "gigawatt",
        3: "hornet",
        4: "ghost",
        6: "bull",        // Abrams (atlas)
        7: "wraith",
        8: "engineer",    // McGinnis (forge)
        10: "chrono",
        11: "sumo",       // Dynamo
        12: "kelvin",
        13: "haze",
        14: "astro",      // Holliday
        15: "bebop",
        16: "nano",       // Calico
        17: "archer",     // Grey Talon (orion)
        18: "digger",     // Mo & Krill (krill)
        19: "shiv",
        20: "tengu",      // Ivy
        21: "kali",
        25: "warden",
        27: "yamato",
        31: "lash",
        35: "viscous",
        38: "gunslinger",
        39: "yakuza",
        46: "genericperson",
        48: "wrecker",
        49: "rutger",
        50: "synth",      // Pocket
        51: "thumper",
        52: "mirage",
        53: "slork",      // Fathom
        54: "cadence",
        55: "targetdummy",
        56: "bomber",
        57: "shieldguy",
        58: "viper",      // Vyper
        59: "vandal",
        60: "magician",   // Sinclair
        61: "trapper",
        62: "operative",  // Raven
        63: "vampirebat", // Mina
        64: "drifter",
        65: "priest",     // Venator
        66: "frank",      // Victor
        67: "bookworm",   // Paige
        68: "boho",
        69: "doorman",
        70: "skyrunner",
        71: "swan",
        72: "punkgoat",   // Billy
        73: "druid",
        74: "graf",
        75: "fortuna",
        76: "necro",      // Graves
        77: "fencer",     // Apollo
        79: "familiar",   // Rem
        80: "werewolf",   // Silver
        81: "unicorn",    // Celeste
        82: "opera",
    };

    // Localized display name (lowercase) -> icon filename fallback
    const HERO_NAME_TO_ICON = {
        "infernus": "inferno",
        "seven": "gigawatt",
        "vindicta": "hornet",
        "lady geist": "ghost",
        "abrams": "bull",
        "wraith": "wraith",
        "mcginnis": "engineer",
        "paradox": "chrono",
        "dynamo": "sumo",
        "kelvin": "kelvin",
        "haze": "haze",
        "holliday": "astro",
        "bebop": "bebop",
        "calico": "nano",
        "grey talon": "archer",
        "mo & krill": "digger",
        "shiv": "shiv",
        "ivy": "tengu",
        "warden": "warden",
        "yamato": "yamato",
        "lash": "lash",
        "viscous": "viscous",
        "pocket": "synth",
        "mirage": "mirage",
        "vyper": "viper",
        "sinclair": "magician",
        "mina": "vampirebat",
        "drifter": "drifter",
        "venator": "priest",
        "victor": "frank",
        "paige": "bookworm",
        "the doorman": "doorman",
        "doorman": "doorman",
        "billy": "punkgoat",
        "graves": "necro",
        "apollo": "fencer",
        "rem": "familiar",
        "silver": "werewolf",
        "celeste": "unicorn",
        "violet": "artist",
        "fathom": "slork",
        "raven": "operative",
        "solomon": "chessmaster",
    };

    const ctxPanel = $.GetContextPanel();

    // Cached native HUD panel handles (avoid DOM tree walks!)
    let hudRoot = null;
    let cachedHudCore = null;
    let cachedEscapeMenu = null;
    let cachedPlayersList = null;
    let cachedDamageListener = null;
    let cachedTopBarTeams = null;
    let cachedFriendlyTopBar = []; // [CitadelHudTopBarPlayer]
    let cachedAllyEntries = [];    // [CitadelPlayersListEntry]
    let lastRosterSyncMs = 0;

    // Our own UI panel handles
    let overlayRoot = null;
    let globalListener = null;
    let wheelContainer = null;
    let hubStatusLabel = null;
    let muteSpeakerBtn = null;
    let muteSpeakerLabel = null;
    let muteAllBtn = null;
    let muteAllLabel = null;
    let modeToggleLabel = null;
    let triggerToggleLabel = null;
    let listToggleBtn = null;
    let listToggleLabel = null;
    let listPanel = null;
    let listScroll = null;
    let listEmptyLabel = null;
    let autoMuteBtn = null;
    let autoMuteLabel = null;
    let autoSaveBtn = null;
    let autoSaveLabel = null;
    let ioEntry = null;
    let clearBtnLabel = null;
    let persistBadgeLabel = null;
    let toastPanel = null;
    let toastLabel = null;

    // Cross-restart localStorage bridge state (event-driven, zero tick overhead)
    let storagePanel = null;
    let storageReady = false;
    let storageSeq = 0;
    let readChunks = [];
    let pendingSaveJson = null;
    let writeInFlight = null; // { seq, chunks, nextIdx }

    let slotNodes = [];
    let currentTeammates = [];
    let lastPositionedCount = -1;
    let hoveredSlotIndex = -1;
    let sectorSelectedIndex = -1;

    // Modes & state
    let releaseToMute = CONFIG.RELEASE_TO_MUTE_DEFAULT;
    let triggerMode = CONFIG.TRIGGER_MODE_DEFAULT;
    let autoMuteEnabled = CONFIG.AUTO_MUTE_ENABLED_DEFAULT;
    let autoSaveMutes = CONFIG.AUTO_SAVE_MUTES_DEFAULT;
    let listOpen = false;
    let clearConfirmUntilMs = 0;
    let sandboxDemoMode = false;

    let triggerDownSinceMs = 0;
    let wheelOpen = false;
    let toastHideTimer = null;
    let sectorTimer = null;
    let lastSpeaker = null; // { name, hero, slotIndex, timestampMs }

    // Persistent Offline Automute Store:
    // map[key] = { key, name, hero, icon, addedAt }
    // where key = normalized lowercase player name (or accountId if present)
    let autoMuteMap = Object.create(null);
    let sessionAutoMutedKeys = Object.create(null);

    function log(msg) {
        if (CONFIG.DEBUG) {
            try { $.Msg("[RadialMute] " + msg); } catch (_) {}
        }
    }

    function isValid(p) {
        if (!p) return false;
        try { return typeof p.IsValid === "function" ? p.IsValid() : true; } catch (_) { return false; }
    }

    function nowMs() {
        return Date.now();
    }

    function normKey(name) {
        return String(name || "").trim().toLowerCase();
    }

    function iconPathFor(heroId, heroName) {
        let alias = "";
        if (heroId && HERO_ID_TO_ICON[heroId]) {
            alias = HERO_ID_TO_ICON[heroId];
        } else if (heroName) {
            const low = String(heroName).trim().toLowerCase();
            alias = HERO_NAME_TO_ICON[low] || "";
        }
        return alias ? ("s2r://panorama/images/heroes/" + alias + "_mm_psd.vtex") : "";
    }

    function cleanHeroLabel(raw) {
        if (!raw) return "";
        const s = String(raw).trim();
        const m = s.match(/^(?:Level|Lvl\.?)\s*\d+\s+(.+)$/i);
        return m ? m[1].trim() : s;
    }

    // ---- Offline Automute Store (Session Attribute + Optional Disk localStorage) ----
    function serializeStore() {
        return JSON.stringify({
            v: 1,
            autoMute: autoMuteEnabled,
            autoSave: autoSaveMutes,
            list: Object.values(autoMuteMap),
        });
    }

    function applyStoreJson(raw, mergeExisting) {
        if (!raw) return false;
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed.autoMute === "boolean") autoMuteEnabled = parsed.autoMute;
            if (typeof parsed.autoSave === "boolean") autoSaveMutes = parsed.autoSave;
            if (Array.isArray(parsed.list)) {
                if (!mergeExisting) autoMuteMap = Object.create(null);
                for (let i = 0; i < parsed.list.length; i++) {
                    const item = parsed.list[i];
                    if (item && item.name) {
                        const k = normKey(item.key || item.name);
                        if (k) {
                            autoMuteMap[k] = {
                                key: k,
                                name: String(item.name).trim(),
                                hero: String(item.hero || ""),
                                icon: String(item.icon || iconPathFor(0, item.hero || "")),
                                addedAt: item.addedAt || nowMs(),
                            };
                        }
                    }
                }
            }
            return true;
        } catch (e) {
            log("applyStoreJson error: " + e);
            return false;
        }
    }

    function saveStore() {
        const payload = serializeStore();
        if (isValid(hudRoot)) {
            try { hudRoot.SetAttributeString(STORE_ATTR, payload); } catch (_) {}
        }
        queueDiskSave(payload);
    }

    function loadStore() {
        if (!isValid(hudRoot)) return;
        try {
            const raw = hudRoot.GetAttributeString(STORE_ATTR, "");
            if (raw) applyStoreJson(raw, false);
        } catch (e) {
            log("loadStore error: " + e);
        }
    }

    function updatePersistBadge() {
        if (!isValid(persistBadgeLabel)) return;
        if (!CONFIG.STORAGE_URL) {
            persistBadgeLabel.text = "SESSION ONLY (NO STORAGE URL)";
        } else if (storageReady) {
            persistBadgeLabel.text = "AUTO-SAVED TO DISK";
        } else {
            persistBadgeLabel.text = "CONNECTING LOCAL STORAGE...";
        }
    }

    function sendStorageHash(hashStr) {
        if (!CONFIG.STORAGE_URL || !isValid(storagePanel)) return;
        try {
            storagePanel.SetURL(CONFIG.STORAGE_URL + "#" + hashStr);
        } catch (_) {}
    }

    function queueDiskSave(jsonStr) {
        if (!CONFIG.STORAGE_URL) return;
        pendingSaveJson = jsonStr;
        if (storageReady && !writeInFlight) flushNextDiskSave();
    }

    function flushNextDiskSave() {
        if (!storageReady || writeInFlight || pendingSaveJson === null) return;
        const payload = pendingSaveJson;
        pendingSaveJson = null;
        const seq = String(++storageSeq);
        const chunks = [];
        for (let i = 0; i < payload.length; i += WRITE_CHUNK_SIZE) {
            chunks.push(payload.slice(i, i + WRITE_CHUNK_SIZE));
        }
        if (chunks.length === 0) chunks.push("");
        writeInFlight = { seq, chunks, nextIdx: 0 };
        sendStorageHash("put:" + seq + ":0:" + chunks.length + ":" + encodeURIComponent(chunks[0]));
    }

    function handleStorageTitle(rawTitle) {
        const s = String(rawTitle || "");
        if (s.indexOf("RMS:") !== 0) return;
        const body = s.slice(4).split("|")[0];
        const parts = body.split(":");
        const cmd = parts[0];

        if (cmd === "ready") {
            const totalChunks = parseInt(parts[1] || "0", 10) || 0;
            storageReady = true;
            updatePersistBadge();
            if (totalChunks > 0) {
                readChunks = new Array(totalChunks);
                sendStorageHash("get:" + (++storageSeq) + ":0");
            } else if (pendingSaveJson !== null) {
                flushNextDiskSave();
            }
            return;
        }

        if (cmd === "chunk") {
            const seq = parts[1];
            const idx = parseInt(parts[2] || "0", 10) || 0;
            const total = parseInt(parts[3] || "0", 10) || 0;
            const encoded = parts.slice(4).join(":");
            if (total === 0) {
                if (pendingSaveJson !== null) flushNextDiskSave();
                return;
            }
            try { readChunks[idx] = decodeURIComponent(encoded); } catch (_) { return; }
            if (idx + 1 < total) {
                sendStorageHash("get:" + seq + ":" + (idx + 1));
            } else {
                const full = readChunks.join("");
                readChunks = [];
                if (applyStoreJson(full, /*mergeExisting*/ savedCount() > 0)) {
                    if (isValid(hudRoot)) {
                        try { hudRoot.SetAttributeString(STORE_ATTR, serializeStore()); } catch (_) {}
                    }
                    updateListCountBadge();
                    updateListToggleButtons();
                    if (listOpen) rebuildListRows();
                    if (autoMuteEnabled && currentTeammates.length > 0) applyAutoMuteList();
                    if (wheelOpen) updateWheelCards();
                }
                if (pendingSaveJson !== null) flushNextDiskSave();
            }
            return;
        }

        if (cmd === "ack" && writeInFlight && parts[1] === writeInFlight.seq) {
            const next = writeInFlight.nextIdx + 1;
            if (next < writeInFlight.chunks.length) {
                writeInFlight.nextIdx = next;
                sendStorageHash(
                    "put:" + writeInFlight.seq + ":" + next + ":" + writeInFlight.chunks.length +
                    ":" + encodeURIComponent(writeInFlight.chunks[next])
                );
            }
            return;
        }

        if (cmd === "saved" && writeInFlight && parts[1] === writeInFlight.seq) {
            writeInFlight = null;
            if (pendingSaveJson !== null) flushNextDiskSave();
        }
    }

    function initDiskStorage() {
        if (!CONFIG.STORAGE_URL || !isValid(overlayRoot)) {
            updatePersistBadge();
            return;
        }
        try {
            storagePanel = $.CreatePanel("CitadelHTMLPanel", overlayRoot, STORAGE_PANEL_ID);
            if (!isValid(storagePanel)) return;
            storagePanel.style.width = "1px";
            storagePanel.style.height = "1px";
            storagePanel.style.opacity = "0.001";
            storagePanel.hittest = false;
            $.RegisterEventHandler("HTMLTitle", storagePanel, (_p, title) => handleStorageTitle(title));
            storagePanel.SetURL(CONFIG.STORAGE_URL);
            updatePersistBadge();
            // One-shot cold-boot ping if initial page load title arrived before handler attached
            $.Schedule(2.5, () => {
                if (!storageReady && isValid(storagePanel)) {
                    sendStorageHash("ping:" + (++storageSeq));
                }
            });
        } catch (e) {
            log("initDiskStorage error: " + e);
        }
    }

    function savedCount() {
        return Object.keys(autoMuteMap).length;
    }

    function isPlayerSaved(name) {
        const k = normKey(name);
        return !!(k && autoMuteMap[k]);
    }

    function addSavedPlayer(name, hero, icon) {
        const k = normKey(name);
        if (!k) return false;
        const existed = !!autoMuteMap[k];
        autoMuteMap[k] = {
            key: k,
            name: String(name).trim(),
            hero: String(hero || (autoMuteMap[k]?.hero || "")),
            icon: String(icon || (autoMuteMap[k]?.icon || "")),
            addedAt: autoMuteMap[k]?.addedAt || nowMs(),
        };
        saveStore();
        updateListCountBadge();
        if (listOpen) rebuildListRows();
        return !existed;
    }

    function removeSavedPlayer(keyOrName) {
        const k = normKey(keyOrName);
        if (!k || !autoMuteMap[k]) return false;
        delete autoMuteMap[k];
        delete sessionAutoMutedKeys[k];
        saveStore();
        updateListCountBadge();
        if (listOpen) rebuildListRows();
        return true;
    }

    // Export format: clean compact JSON prefixed with RM1: (human-readable & copy-pasteable)
    function buildExportString() {
        const entries = Object.values(autoMuteMap).map(e => ({
            n: e.name,
            h: e.hero || undefined,
        }));
        return "RM1:" + JSON.stringify(entries);
    }

    function parseImportString(rawText) {
        const txt = String(rawText || "").trim();
        if (!txt) return [];
        const out = [];

        // Format 1: RM1:[{n,h}, ...] or raw JSON array
        let jsonPart = txt.indexOf("RM1:") === 0 ? txt.slice(4).trim() : txt;
        if (jsonPart.startsWith("[") || jsonPart.startsWith("{")) {
            try {
                const parsed = JSON.parse(jsonPart);
                const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.list) ? parsed.list : []);
                for (let i = 0; i < arr.length; i++) {
                    const it = arr[i];
                    if (typeof it === "string" && it.trim()) {
                        out.push({ name: it.trim(), hero: "" });
                    } else if (it && (it.n || it.name)) {
                        out.push({
                            name: String(it.n || it.name).trim(),
                            hero: String(it.h || it.hero || "").trim(),
                        });
                    }
                }
                if (out.length > 0) return out;
            } catch (_) {}
        }

        // Format 2: Fallback plain newline/comma separated player names
        const parts = txt.split(/[\r\n,;]+/);
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i].trim();
            if (p && p.length <= 64) out.push({ name: p, hero: "" });
        }
        return out;
    }

    // ---- Toast ----
    function showToast(text, durationSec) {
        if (!isValid(toastPanel) || !isValid(toastLabel)) return;
        toastLabel.text = text;
        toastPanel.AddClass("RM_ToastVisible");
        if (toastHideTimer !== null) {
            try { $.CancelScheduled(toastHideTimer); } catch (_) {}
            toastHideTimer = null;
        }
        toastHideTimer = $.Schedule(durationSec || 1.6, () => {
            toastHideTimer = null;
            if (isValid(toastPanel)) toastPanel.RemoveClass("RM_ToastVisible");
        });
    }

    // ---- O(1) Direct Native HUD Handle Resolution (ZERO full-tree walks!) ----
    function findHudRoot() {
        let p = ctxPanel;
        let top = p;
        for (let i = 0; i < 20 && isValid(p); i++) {
            top = p;
            if (p.paneltype === "CitadelHud" || p.id === "Hud") return p;
            let parent = null;
            try { parent = p.GetParent(); } catch (_) { break; }
            if (!isValid(parent) || parent === p) break;
            p = parent;
        }
        return top;
    }

    function ensureNativeHandles() {
        if (!isValid(hudRoot)) hudRoot = findHudRoot();
        if (!isValid(hudRoot)) return;

        if (!isValid(cachedHudCore)) {
            const kids = hudRoot.Children();
            for (let i = 0; i < kids.length; i++) {
                if (kids[i].BHasClass("HudCore")) {
                    cachedHudCore = kids[i];
                    break;
                }
            }
        }
        if (!isValid(cachedEscapeMenu)) {
            cachedEscapeMenu = hudRoot.FindChild("EscapeMenu");
        }
        if (!isValid(cachedDamageListener) && isValid(cachedHudCore)) {
            const stats = cachedHudCore.FindChild("StatsAndModsContainer");
            if (isValid(stats)) cachedDamageListener = stats.FindChild("DamageReportGlobalClassListener");
        }
        if (!isValid(cachedTopBarTeams) && isValid(cachedHudCore)) {
            const topBar = cachedHudCore.FindChild("TopBar");
            if (isValid(topBar)) cachedTopBarTeams = topBar.FindChild("TeamsContainer");
        }
        if (!isValid(cachedPlayersList) && isValid(cachedEscapeMenu)) {
            cachedPlayersList = cachedEscapeMenu.FindChildTraverse("PlayersList");
            if (!isValid(cachedPlayersList)) {
                // Direct shallow scan inside EscapeMenu children for CitadelPlayersList
                const stack = [cachedEscapeMenu];
                let steps = 0;
                while (stack.length > 0 && steps++ < 40) {
                    const cur = stack.pop();
                    if (!isValid(cur)) continue;
                    if (cur.paneltype === "CitadelPlayersList") {
                        cachedPlayersList = cur;
                        break;
                    }
                    const ch = cur.Children ? cur.Children() : [];
                    for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
                }
            }
        }
    }

    function refreshRosterCache(force) {
        const t = nowMs();
        if (!force && (t - lastRosterSyncMs) < CONFIG.ROSTER_SYNC_MS && cachedAllyEntries.length > 0 && cachedAllyEntries.every(isValid)) {
            return;
        }
        lastRosterSyncMs = t;
        ensureNativeHandles();

        // 1. Resolve friendly TopBar player panels via direct O(1) path
        cachedFriendlyTopBar = [];
        if (isValid(cachedTopBarTeams)) {
            const teams = cachedTopBarTeams.Children();
            for (let ti = 0; ti < teams.length; ti++) {
                const contents = teams[ti].FindChild("PlayerContents");
                const container = isValid(contents) ? contents.FindChild("PlayersContainer") : null;
                if (!isValid(container)) continue;
                const players = container.Children();
                let hasLocal = false;
                for (let pi = 0; pi < players.length; pi++) {
                    if (players[pi].BHasClass("LocalPlayer")) {
                        hasLocal = true;
                        break;
                    }
                }
                if (hasLocal) {
                    for (let pi = 0; pi < players.length; pi++) {
                        const pl = players[pi];
                        if (isValid(pl) && !pl.BHasClass("LocalPlayer") && !pl.BHasClass("Empty")) {
                            cachedFriendlyTopBar.push(pl);
                        }
                    }
                    break;
                }
            }
        }

        // 2. Resolve ally CitadelPlayersListEntry panels via direct O(1) path
        cachedAllyEntries = [];
        if (isValid(cachedPlayersList)) {
            const teamsWrap = cachedPlayersList.FindChild("Teams");
            const teamPanels = isValid(teamsWrap) ? teamsWrap.Children() : [];
            let chosenEntries = [];
            for (let ti = 0; ti < teamPanels.length; ti++) {
                const tp = teamPanels[ti];
                const entriesWrap = tp.FindChild("TeamEntries");
                if (!isValid(entriesWrap)) continue;
                const entries = entriesWrap.Children();
                // Check if this team panel has LocalTeamControls
                const hdr = tp.FindChild("TeamHeader") || tp.Children()[0];
                const isLocalTeam = isValid(hdr) && (hdr.BHasClass("LocalTeamControls") || !!hdr.FindChild("TeamControls"));
                if (entries.length > 0 && (isLocalTeam || chosenEntries.length === 0)) {
                    chosenEntries = entries;
                    if (isLocalTeam) break;
                }
            }
            const hasAnyMuteable = chosenEntries.some(e => isValid(e) && e.BHasClass("CanBeMuted"));
            for (let i = 0; i < chosenEntries.length; i++) {
                const e = chosenEntries[i];
                if (!isValid(e) || e.BHasClass("LocalPlayer")) continue;
                if (hasAnyMuteable && !e.BHasClass("CanBeMuted")) continue;
                cachedAllyEntries.push(e);
                if (cachedAllyEntries.length >= 5) break;
            }
        }

        // 3. Build lightweight currentTeammates view & run auto-mute check if enabled
        rebuildTeammatesFromCache();
        if (autoMuteEnabled && savedCount() > 0 && currentTeammates.length > 0) {
            applyAutoMuteList();
        }
    }

    function readHeroBadgeId(panel) {
        if (!isValid(panel)) return 0;
        try {
            const badge = panel.FindChildTraverse("HeroBadge");
            if (isValid(badge) && badge.heroid) return Number(badge.heroid) || 0;
        } catch (_) {}
        return 0;
    }

    function rebuildTeammatesFromCache() {
        const list = [];
        for (let i = 0; i < cachedAllyEntries.length; i++) {
            const entry = cachedAllyEntries[i];
            if (!isValid(entry)) continue;

            const main = entry.FindChild("MainContents");
            const details = isValid(main) ? main.Children().find(c => c.BHasClass("Details")) : null;
            const controls = entry.Children().find(c => c.BHasClass("Controls"));

            let nameEl = null, heroEl = null, muteBtn = null, unmuteBtn = null;
            if (isValid(details)) {
                const dc = details.Children();
                for (let j = 0; j < dc.length; j++) {
                    if (dc[j].BHasClass("PlayerName")) nameEl = dc[j];
                    else if (dc[j].BHasClass("PlayerHero")) heroEl = dc[j];
                }
            }
            if (isValid(controls)) {
                const cc = controls.Children();
                for (let j = 0; j < cc.length; j++) {
                    if (cc[j].BHasClass("MuteButton")) muteBtn = cc[j];
                    else if (cc[j].BHasClass("UnmuteButton")) unmuteBtn = cc[j];
                }
            }

            const playerName = (isValid(nameEl) && nameEl.text) ? String(nameEl.text).trim() : ("Teammate " + (i + 1));
            const heroName = (isValid(heroEl) && heroEl.text) ? cleanHeroLabel(heroEl.text) : ("Slot " + (i + 1));
            const topBarPanel = cachedFriendlyTopBar[i] || null;
            const heroId = readHeroBadgeId(main) || readHeroBadgeId(topBarPanel);
            const icon = iconPathFor(heroId, heroName);
            const speaking = isValid(topBarPanel) && (topBarPanel.BHasClass("PlayerIsSpeaking") || topBarPanel.BHasClass("IsSpeaking"));

            list.push({
                slotIndex: i,
                entry,
                muteBtn,
                unmuteBtn,
                topBarPanel,
                name: playerName,
                hero: heroName,
                heroId,
                icon,
                muted: entry.BHasClass("IsMuted"),
                canMute: entry.BHasClass("CanBeMuted"),
                speaking,
                isDemo: false,
            });
        }

        if (list.length === 0 && sandboxDemoMode) {
            const demos = [
                { hero: "Haze", icon: iconPathFor(13, "Haze"), name: "SandboxPlayer1" },
                { hero: "Abrams", icon: iconPathFor(6, "Abrams"), name: "SandboxPlayer2" },
                { hero: "Seven", icon: iconPathFor(2, "Seven"), name: "SandboxPlayer3" },
                { hero: "Ivy", icon: iconPathFor(20, "Ivy"), name: "SandboxPlayer4" },
                { hero: "Pocket", icon: iconPathFor(50, "Pocket"), name: "SandboxPlayer5" },
            ];
            for (let i = 0; i < demos.length; i++) {
                const d = demos[i];
                list.push({
                    slotIndex: i,
                    entry: null,
                    muteBtn: null,
                    unmuteBtn: null,
                    topBarPanel: null,
                    name: d.name,
                    hero: d.hero,
                    heroId: 0,
                    icon: d.icon,
                    muted: isPlayerSaved(d.name),
                    canMute: true,
                    speaking: i === 1 && !isPlayerSaved(d.name),
                    isDemo: true,
                });
            }
        }

        currentTeammates = list;
    }

    function applyAutoMuteList() {
        for (let i = 0; i < currentTeammates.length; i++) {
            const tm = currentTeammates[i];
            if (!tm || tm.isDemo || !tm.canMute) continue;
            const k = normKey(tm.name);
            if (!k || !autoMuteMap[k] || sessionAutoMutedKeys[k]) continue;
            sessionAutoMutedKeys[k] = true;
            // Refresh hero/icon metadata on saved entry
            if (tm.hero) autoMuteMap[k].hero = tm.hero;
            if (tm.icon) autoMuteMap[k].icon = tm.icon;
            if (!tm.muted) {
                setTeammateMuted(tm, true, /*skipAutoSave*/ true);
                showToast("Auto-muted " + tm.name + " (" + tm.hero + ")", 2.2);
            }
        }
    }

    // Ultra-cheap speaking check (only reads BHasClass on up to 5 cached panels!)
    function sampleSpeakingFast() {
        const t = nowMs();
        for (let i = 0; i < currentTeammates.length; i++) {
            const tm = currentTeammates[i];
            if (isValid(tm.topBarPanel)) {
                const sp = tm.topBarPanel.BHasClass("PlayerIsSpeaking") || tm.topBarPanel.BHasClass("IsSpeaking");
                tm.speaking = sp;
                if (sp) {
                    lastSpeaker = { name: tm.name, hero: tm.hero, slotIndex: i, timestampMs: t };
                }
            }
            if (isValid(tm.entry)) {
                tm.muted = tm.entry.BHasClass("IsMuted");
            }
        }
    }

    function setTeammateMuted(tm, shouldMute, skipAutoSave) {
        if (!tm) return false;

        if (tm.isDemo) {
            tm.muted = !!shouldMute;
            if (!skipAutoSave && autoSaveMutes) {
                if (shouldMute) addSavedPlayer(tm.name, tm.hero, tm.icon);
                else removeSavedPlayer(tm.name);
            }
            showToast((shouldMute ? "Muted " : "Unmuted ") + tm.hero + " (Demo)");
            updateWheelCards();
            return true;
        }

        if (!isValid(tm.entry)) {
            showToast("Open Esc once to sync players list");
            return false;
        }

        const btn = shouldMute ? tm.muteBtn : tm.unmuteBtn;
        try {
            $.DispatchEvent("CitadelPlayerListEntrySetMuted", isValid(btn) ? btn : tm.entry, !!shouldMute);
        } catch (e) {
            try { if (isValid(btn)) $.DispatchEvent("Activated", btn, "mouse"); } catch (_) {}
        }

        tm.muted = !!shouldMute;
        if (!skipAutoSave && autoSaveMutes) {
            if (shouldMute) addSavedPlayer(tm.name, tm.hero, tm.icon);
            else removeSavedPlayer(tm.name);
        }

        if (!skipAutoSave) {
            showToast((shouldMute ? "Muted " : "Unmuted ") + tm.hero + " (" + tm.name + ")");
        }
        $.Schedule(0.08, () => {
            sampleSpeakingFast();
            if (wheelOpen) updateWheelCards();
        });
        return true;
    }

    function toggleTeammateMute(tm) {
        if (!tm) return;
        setTeammateMuted(tm, !tm.muted, false);
    }

    function toggleTeammateSaved(tm) {
        if (!tm) return;
        if (isPlayerSaved(tm.name)) {
            removeSavedPlayer(tm.name);
            showToast("Removed " + tm.name + " from Automute List");
        } else {
            addSavedPlayer(tm.name, tm.hero, tm.icon);
            if (!tm.muted) setTeammateMuted(tm, true, true);
            showToast("Saved " + tm.name + " to Automute List");
        }
        if (wheelOpen) updateWheelCards();
    }

    // ---- Trigger & Blocking State (O(1) cached class checks only!) ----
    function isBlockingMenuOpen() {
        if (!isValid(hudRoot)) return true;
        try {
            if (hudRoot.BHasClass("InHideout") || hudRoot.BHasClass("Hideout")) return true;
            if (hudRoot.BHasClass("ShopOpen") || hudRoot.BHasClass("PopupVisible")) return true;
            if (isValid(cachedEscapeMenu) && (cachedEscapeMenu.BHasClass("Visible") || cachedEscapeMenu.BHasClass("ShowEscapeMenu"))) {
                return true;
            }
        } catch (_) {}
        return false;
    }

    function isTriggerHeld() {
        try {
            if (triggerMode === "tab") {
                if (isValid(globalListener) && globalListener.BHasClass("gScoreboardOpen")) return true;
                if (isValid(hudRoot) && (hudRoot.BHasClass("wants_scoreboard") || hudRoot.BHasClass("gScoreboardOpen"))) return true;
                if (isValid(cachedDamageListener) && cachedDamageListener.BHasClass("gScoreboardOpen")) return true;
                return false;
            }
            if (isValid(globalListener) && globalListener.BHasClass("gDetailView")) return true;
            if (isValid(ctxPanel) && ctxPanel.BHasClass("gDetailView")) return true;
        } catch (_) {}
        return false;
    }

    // ---- Sector Cursor Tracking (ONLY active when wheel open + Release Mode ON) ----
    function tickSectorCursor() {
        sectorTimer = null;
        if (!wheelOpen || !releaseToMute || listOpen) return;
        try {
            const count = currentTeammates.length;
            if (count > 0 && isValid(wheelContainer)) {
                const pos = globalThis.GameUI?.GetCursorPosition?.();
                const winPos = wheelContainer.GetPositionWithinWindow?.();
                const w = wheelContainer.actuallayoutwidth || 0;
                const h = wheelContainer.actuallayoutheight || 0;
                if (pos && pos.length >= 2 && winPos && w > 0 && h > 0) {
                    const cx = winPos.x + w * 0.5;
                    const cy = winPos.y + h * 0.5;
                    const dx = pos[0] - cx;
                    const dy = pos[1] - cy;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    const scale = wheelContainer.actualuiscale_x || 1.0;
                    const deadzone = CONFIG.SECTOR_DEADZONE_PX * scale;
                    const maxRadius = (CONFIG.WHEEL_RADIUS_PX + 120) * scale;

                    if (dist < deadzone || dist > maxRadius) {
                        sectorSelectedIndex = -1;
                    } else {
                        let angle = Math.atan2(dy, dx) + Math.PI / 2;
                        if (angle < 0) angle += 2 * Math.PI;
                        const step = (2 * Math.PI) / count;
                        sectorSelectedIndex = Math.floor(((angle + step * 0.5) % (2 * Math.PI)) / step);
                    }

                    const activeIdx = hoveredSlotIndex >= 0 ? hoveredSlotIndex : sectorSelectedIndex;
                    for (let i = 0; i < slotNodes.length; i++) {
                        if (isValid(slotNodes[i].panel)) {
                            slotNodes[i].panel.SetHasClass("RM_Hovered", i === activeIdx);
                        }
                    }
                    if (activeIdx >= 0 && currentTeammates[activeIdx] && isValid(hubStatusLabel)) {
                        const tm = currentTeammates[activeIdx];
                        hubStatusLabel.text = (tm.muted ? "Unmute " : "Mute ") + tm.hero;
                    } else if (hoveredSlotIndex === -1) {
                        updateHubStatusDefault();
                    }
                }
            }
        } catch (_) {}

        if (wheelOpen && releaseToMute && !listOpen) {
            sectorTimer = $.Schedule(CONFIG.SECTOR_POLL_SEC, tickSectorCursor);
        }
    }

    // ---- Automute List Drawer UI ----
    function updateListCountBadge() {
        if (isValid(listToggleLabel)) {
            listToggleLabel.text = "LIST (" + savedCount() + ")";
        }
    }

    function updateListToggleButtons() {
        if (isValid(autoMuteBtn) && isValid(autoMuteLabel)) {
            autoMuteBtn.SetHasClass("RM_On", autoMuteEnabled);
            autoMuteLabel.text = autoMuteEnabled ? "AUTOMUTE: ON" : "AUTOMUTE: OFF";
        }
        if (isValid(autoSaveBtn) && isValid(autoSaveLabel)) {
            autoSaveBtn.SetHasClass("RM_On", autoSaveMutes);
            autoSaveLabel.text = autoSaveMutes ? "AUTOSAVE: ON" : "AUTOSAVE: OFF";
        }
    }

    function rebuildListRows() {
        if (!isValid(listScroll)) return;
        listScroll.RemoveAndDeleteChildren();

        const entries = Object.values(autoMuteMap).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
        if (entries.length === 0) {
            listEmptyLabel = $.CreatePanel("Label", listScroll, "RM_ListEmptyLabel");
            listEmptyLabel.text = "No saved players yet.\nMute a teammate or paste an export below.";
            return;
        }

        for (let i = 0; i < entries.length; i++) {
            const item = entries[i];
            const row = $.CreatePanel("Panel", listScroll, "");
            row.AddClass("RM_SavedRow");

            if (item.icon) {
                const img = $.CreatePanel("Image", row, "");
                img.AddClass("RM_SavedRowIcon");
                img.SetImage(item.icon);
            }

            const lbl = $.CreatePanel("Label", row, "");
            lbl.AddClass("RM_SavedRowName");
            lbl.text = item.hero ? (item.name + "  (" + item.hero + ")") : item.name;

            const rmBtn = $.CreatePanel("Button", row, "");
            rmBtn.AddClass("RM_SavedRowRemove");
            const rmLbl = $.CreatePanel("Label", rmBtn, "");
            rmLbl.AddClass("RM_SmallBtnLabel");
            rmLbl.text = "X";
            rmBtn.SetPanelEvent("onactivate", () => {
                removeSavedPlayer(item.key);
                showToast("Removed " + item.name);
                if (wheelOpen) updateWheelCards();
            });
        }
    }

    function setListOpen(open) {
        listOpen = !!open;
        if (isValid(listPanel)) listPanel.SetHasClass("RM_ListOpen", listOpen);
        if (isValid(listToggleBtn)) listToggleBtn.SetHasClass("RM_ActiveBtn", listOpen);
        if (listOpen) {
            updateListToggleButtons();
            rebuildListRows();
            if (isValid(ioEntry)) ioEntry.text = buildExportString();
        }
    }

    // ---- Build UI Panels Once ----
    function buildUI() {
        ensureNativeHandles();
        if (!isValid(hudRoot)) return false;

        loadStore();

        const existing = hudRoot.FindChild(OVERLAY_ID);
        if (isValid(existing)) {
            try { existing.DeleteAsync(0); } catch (_) {}
        }

        overlayRoot = $.CreatePanel("Panel", hudRoot, OVERLAY_ID);
        try {
            overlayRoot.BLoadLayout("file://{resources}/layout/radial_mute_overlay.xml", false, false) ||
            overlayRoot.BLoadLayout("s2r://panorama/layout/radial_mute_overlay.vxml_c", false, false);
        } catch (e) {
            log("BLoadLayout warning: " + e);
        }
        overlayRoot.hittest = false;
        overlayRoot.hittestchildren = true;
        globalListener = overlayRoot.FindChild("RM_GlobalListener");

        // Toast
        toastPanel = $.CreatePanel("Panel", overlayRoot, "RM_Toast");
        toastPanel.hittest = false;
        toastPanel.hittestchildren = false;
        toastLabel = $.CreatePanel("Label", toastPanel, "RM_ToastLabel");
        toastLabel.text = "";

        // Main radial container
        wheelContainer = $.CreatePanel("Panel", overlayRoot, "RM_WheelContainer");
        wheelContainer.hittest = false;
        wheelContainer.hittestchildren = false;

        const ring = $.CreatePanel("Panel", wheelContainer, "RM_RingVisual");
        ring.hittest = false;
        const innerRing = $.CreatePanel("Panel", wheelContainer, "RM_InnerRingVisual");
        innerRing.hittest = false;

        // Center Hub
        const hub = $.CreatePanel("Panel", wheelContainer, "RM_CenterHub");
        hub.hittest = true;

        const title = $.CreatePanel("Label", hub, "RM_HubTitle");
        title.text = "VOICE MUTE";

        hubStatusLabel = $.CreatePanel("Label", hub, "RM_HubStatus");
        hubStatusLabel.text = "Hold Tab";

        muteSpeakerBtn = $.CreatePanel("Button", hub, "RM_MuteSpeakerBtn");
        muteSpeakerBtn.AddClass("RM_HubActionBtn");
        muteSpeakerLabel = $.CreatePanel("Label", muteSpeakerBtn, "");
        muteSpeakerLabel.AddClass("RM_HubBtnLabel");
        muteSpeakerLabel.text = "MUTE SPEAKER";
        muteSpeakerBtn.SetPanelEvent("onactivate", () => {
            if (currentTeammates.length === 0) {
                sandboxDemoMode = !sandboxDemoMode;
                rebuildTeammatesFromCache();
                lastPositionedCount = -1;
                updateWheelCards();
                return;
            }
            if (lastSpeaker && (nowMs() - lastSpeaker.timestampMs) <= CONFIG.LAST_SPEAKER_WINDOW_MS) {
                const match = currentTeammates.find(t => t.name === lastSpeaker.name || t.slotIndex === lastSpeaker.slotIndex);
                if (match) {
                    setTeammateMuted(match, true, false);
                    return;
                }
            }
            showToast("No recent speaker detected");
        });

        muteAllBtn = $.CreatePanel("Button", hub, "RM_MuteAllBtn");
        muteAllBtn.AddClass("RM_HubActionBtn");
        muteAllLabel = $.CreatePanel("Label", muteAllBtn, "");
        muteAllLabel.AddClass("RM_HubBtnLabel");
        muteAllLabel.text = "MUTE ALL";
        muteAllBtn.SetPanelEvent("onactivate", () => {
            if (currentTeammates.length === 0) return;
            const anyUnmuted = currentTeammates.some(t => !t.muted);
            for (let i = 0; i < currentTeammates.length; i++) {
                setTeammateMuted(currentTeammates[i], anyUnmuted, /*skipAutoSave*/ true);
            }
            showToast(anyUnmuted ? "Muted all teammates" : "Unmuted all teammates");
            updateWheelCards();
        });

        // Footer bar
        const footer = $.CreatePanel("Panel", wheelContainer, "RM_FooterBar");
        footer.hittest = true;
        const hint = $.CreatePanel("Label", footer, "RM_FooterHint");
        hint.text = "L: Mute | R: Save";

        const modeBtn = $.CreatePanel("Button", footer, "RM_ModeToggleBtn");
        modeBtn.AddClass("RM_FooterBtn");
        modeToggleLabel = $.CreatePanel("Label", modeBtn, "");
        modeToggleLabel.AddClass("RM_FooterBtnLabel");
        modeToggleLabel.text = releaseToMute ? "RELEASE" : "CLICK";
        modeBtn.SetPanelEvent("onactivate", () => {
            releaseToMute = !releaseToMute;
            modeToggleLabel.text = releaseToMute ? "RELEASE" : "CLICK";
            showToast(releaseToMute ? "Release-key-to-Mute enabled" : "Click-to-Mute enabled");
            if (releaseToMute && wheelOpen && sectorTimer === null) {
                sectorTimer = $.Schedule(CONFIG.SECTOR_POLL_SEC, tickSectorCursor);
            }
        });

        const trigBtn = $.CreatePanel("Button", footer, "RM_TriggerToggleBtn");
        trigBtn.AddClass("RM_FooterBtn");
        triggerToggleLabel = $.CreatePanel("Label", trigBtn, "");
        triggerToggleLabel.AddClass("RM_FooterBtnLabel");
        triggerToggleLabel.text = "KEY: " + triggerMode.toUpperCase();
        trigBtn.SetPanelEvent("onactivate", () => {
            triggerMode = triggerMode === "tab" ? "alt" : "tab";
            triggerToggleLabel.text = "KEY: " + triggerMode.toUpperCase();
            showToast("Trigger key: " + triggerMode.toUpperCase());
        });

        listToggleBtn = $.CreatePanel("Button", footer, "RM_ListToggleBtn");
        listToggleBtn.AddClass("RM_FooterBtn");
        listToggleLabel = $.CreatePanel("Label", listToggleBtn, "");
        listToggleLabel.AddClass("RM_FooterBtnLabel");
        updateListCountBadge();
        listToggleBtn.SetPanelEvent("onactivate", () => setListOpen(!listOpen));

        // Pre-create 5 radial teammate slot cards with hero character portrait
        slotNodes = [];
        lastPositionedCount = -1;
        for (let i = 0; i < 5; i++) {
            const idx = i;
            const node = $.CreatePanel("Button", wheelContainer, "RM_Slot_" + idx);
            node.AddClass("RM_SlotNode");
            node.hittest = true;
            node.hittestchildren = false;
            node.style.visibility = "collapse";

            const pWrap = $.CreatePanel("Panel", node, "");
            pWrap.AddClass("RM_PortraitWrap");
            const portrait = $.CreatePanel("Image", pWrap, "");
            portrait.AddClass("RM_HeroPortrait");
            const fallback = $.CreatePanel("Label", pWrap, "");
            fallback.AddClass("RM_PortraitFallback");
            fallback.text = "?";
            const mutedX = $.CreatePanel("Label", pWrap, "");
            mutedX.AddClass("RM_MutedOverlay");
            mutedX.text = "X";

            const col = $.CreatePanel("Panel", node, "");
            col.AddClass("RM_SlotTextCol");
            const heroLbl = $.CreatePanel("Label", col, "");
            heroLbl.AddClass("RM_SlotHero");
            const nameLbl = $.CreatePanel("Label", col, "");
            nameLbl.AddClass("RM_SlotName");
            const stateLbl = $.CreatePanel("Label", col, "");
            stateLbl.AddClass("RM_SlotState");

            node.SetPanelEvent("onmouseover", () => {
                hoveredSlotIndex = idx;
                node.AddClass("RM_Hovered");
                const tm = currentTeammates[idx];
                if (tm && isValid(hubStatusLabel)) {
                    hubStatusLabel.text = (tm.muted ? "Unmute " : "Mute ") + tm.hero;
                }
            });
            node.SetPanelEvent("onmouseout", () => {
                if (hoveredSlotIndex === idx) hoveredSlotIndex = -1;
                node.RemoveClass("RM_Hovered");
                updateHubStatusDefault();
            });
            node.SetPanelEvent("onactivate", () => {
                const tm = currentTeammates[idx];
                if (tm) toggleTeammateMute(tm);
            });
            node.SetPanelEvent("oncontextmenu", () => {
                const tm = currentTeammates[idx];
                if (tm) toggleTeammateSaved(tm);
            });

            slotNodes.push({
                index: idx,
                panel: node,
                portraitWrap: pWrap,
                portrait,
                fallback,
                heroLabel: heroLbl,
                nameLabel: nameLbl,
                stateLabel: stateLbl,
                lastIcon: "",
                lastHero: "",
                lastName: "",
                lastState: "",
            });
        }

        // Automute List Manager Drawer (Export / Import)
        listPanel = $.CreatePanel("Panel", overlayRoot, "RM_ListPanel");
        listPanel.hittest = true;

        const lHdr = $.CreatePanel("Panel", listPanel, "RM_ListHeader");
        const lTitle = $.CreatePanel("Label", lHdr, "RM_ListTitle");
        lTitle.text = "AUTOMUTE LIST";
        const lClose = $.CreatePanel("Button", lHdr, "RM_ListCloseBtn");
        const lCloseLbl = $.CreatePanel("Label", lClose, "");
        lCloseLbl.AddClass("RM_SmallBtnLabel");
        lCloseLbl.text = "X";
        lClose.SetPanelEvent("onactivate", () => setListOpen(false));

        persistBadgeLabel = $.CreatePanel("Label", listPanel, "RM_PersistBadge");
        persistBadgeLabel.AddClass("RM_SectionLabel");
        updatePersistBadge();

        const tRow = $.CreatePanel("Panel", listPanel, "RM_ListTogglesRow");
        autoMuteBtn = $.CreatePanel("Button", tRow, "");
        autoMuteBtn.AddClass("RM_SmallToggleBtn");
        autoMuteLabel = $.CreatePanel("Label", autoMuteBtn, "");
        autoMuteLabel.AddClass("RM_SmallBtnLabel");
        autoMuteBtn.SetPanelEvent("onactivate", () => {
            autoMuteEnabled = !autoMuteEnabled;
            saveStore();
            updateListToggleButtons();
            if (autoMuteEnabled) applyAutoMuteList();
        });

        autoSaveBtn = $.CreatePanel("Button", tRow, "");
        autoSaveBtn.AddClass("RM_SmallToggleBtn");
        autoSaveBtn.AddClass("RM_LastInRow");
        autoSaveLabel = $.CreatePanel("Label", autoSaveBtn, "");
        autoSaveLabel.AddClass("RM_SmallBtnLabel");
        autoSaveBtn.SetPanelEvent("onactivate", () => {
            autoSaveMutes = !autoSaveMutes;
            saveStore();
            updateListToggleButtons();
        });
        updateListToggleButtons();

        listScroll = $.CreatePanel("Panel", listPanel, "RM_ListScroll");

        const ioLbl = $.CreatePanel("Label", listPanel, "");
        ioLbl.AddClass("RM_SectionLabel");
        ioLbl.text = "EXPORT / IMPORT CODE (CTRL+V TO PASTE)";

        ioEntry = $.CreatePanel("TextEntry", listPanel, "RM_IoEntry");
        ioEntry.multiline = false;
        ioEntry.maxchars = 4096;

        const ioRow = $.CreatePanel("Panel", listPanel, "RM_IoButtonsRow");

        const copyBtn = $.CreatePanel("Button", ioRow, "");
        copyBtn.AddClass("RM_IoBtn");
        const copyLbl = $.CreatePanel("Label", copyBtn, "");
        copyLbl.AddClass("RM_SmallBtnLabel");
        copyLbl.text = "COPY";
        copyBtn.SetPanelEvent("onactivate", () => {
            const code = buildExportString();
            if (isValid(ioEntry)) ioEntry.text = code;
            try {
                $.DispatchEvent("CopyStringToClipboard", copyBtn, code);
                showToast("Copied " + savedCount() + " saved players to clipboard");
            } catch (_) {
                showToast("Export ready in box (Ctrl+A, Ctrl+C)");
            }
        });

        const mergeBtn = $.CreatePanel("Button", ioRow, "");
        mergeBtn.AddClass("RM_IoBtn");
        const mergeLbl = $.CreatePanel("Label", mergeBtn, "");
        mergeLbl.AddClass("RM_SmallBtnLabel");
        mergeLbl.text = "MERGE";
        mergeBtn.SetPanelEvent("onactivate", () => {
            const items = parseImportString(isValid(ioEntry) ? ioEntry.text : "");
            if (items.length === 0) {
                showToast("Paste a valid RM1:... export or player names");
                return;
            }
            let added = 0;
            for (let i = 0; i < items.length; i++) {
                const icon = iconPathFor(0, items[i].hero);
                if (addSavedPlayer(items[i].name, items[i].hero, icon)) added++;
            }
            showToast("Merged " + added + " new (" + savedCount() + " total)");
            if (autoMuteEnabled) applyAutoMuteList();
            if (wheelOpen) updateWheelCards();
        });

        const replaceBtn = $.CreatePanel("Button", ioRow, "");
        replaceBtn.AddClass("RM_IoBtn");
        const replaceLbl = $.CreatePanel("Label", replaceBtn, "");
        replaceLbl.AddClass("RM_SmallBtnLabel");
        replaceLbl.text = "REPLACE";
        replaceBtn.SetPanelEvent("onactivate", () => {
            const items = parseImportString(isValid(ioEntry) ? ioEntry.text : "");
            if (items.length === 0) {
                showToast("Paste a valid RM1:... export or player names");
                return;
            }
            autoMuteMap = Object.create(null);
            sessionAutoMutedKeys = Object.create(null);
            for (let i = 0; i < items.length; i++) {
                const icon = iconPathFor(0, items[i].hero);
                addSavedPlayer(items[i].name, items[i].hero, icon);
            }
            showToast("Replaced list (" + savedCount() + " players)");
            if (autoMuteEnabled) applyAutoMuteList();
            if (wheelOpen) updateWheelCards();
        });

        const clearBtn = $.CreatePanel("Button", ioRow, "");
        clearBtn.AddClass("RM_IoBtn");
        clearBtn.AddClass("RM_DangerBtn");
        clearBtnLabel = $.CreatePanel("Label", clearBtn, "");
        clearBtnLabel.AddClass("RM_SmallBtnLabel");
        clearBtnLabel.text = "CLEAR";
        clearBtn.SetPanelEvent("onactivate", () => {
            const t = nowMs();
            if (t > clearConfirmUntilMs) {
                clearConfirmUntilMs = t + 3000;
                clearBtnLabel.text = "SURE?";
                $.Schedule(3.1, () => {
                    if (nowMs() > clearConfirmUntilMs && isValid(clearBtnLabel)) {
                        clearBtnLabel.text = "CLEAR";
                    }
                });
                return;
            }
            clearConfirmUntilMs = 0;
            clearBtnLabel.text = "CLEAR";
            autoMuteMap = Object.create(null);
            sessionAutoMutedKeys = Object.create(null);
            saveStore();
            updateListCountBadge();
            rebuildListRows();
            if (isValid(ioEntry)) ioEntry.text = buildExportString();
            showToast("Automute list cleared");
            if (wheelOpen) updateWheelCards();
        });

        // Subscribe to native scoreboard toggle event for instant response
        try {
            $.RegisterForUnhandledEvent("CitadelScoreboardToggle", () => {
                $.Schedule(0.02, checkTriggerState);
            });
        } catch (_) {}

        initDiskStorage();
        log("Zero-lag Radial Mute UI ready.");
        return true;
    }

    function updateHubStatusDefault() {
        if (!isValid(hubStatusLabel)) return;
        if (currentTeammates.length === 0) {
            hubStatusLabel.text = "0 Teammates";
            return;
        }
        const mutedCount = currentTeammates.filter(t => t.muted).length;
        hubStatusLabel.text = mutedCount > 0
            ? (mutedCount + "/" + currentTeammates.length + " Muted")
            : (currentTeammates.length + " Teammates");
    }

    function updateWheelCards() {
        const count = currentTeammates.length;
        const centerX = 290; // half of 580px container
        const centerY = 290;
        const cardW = 176;
        const cardH = 66;
        const r = CONFIG.WHEEL_RADIUS_PX;
        const needsReposition = count !== lastPositionedCount;

        for (let i = 0; i < slotNodes.length; i++) {
            const s = slotNodes[i];
            if (!isValid(s.panel)) continue;

            if (i >= count) {
                if (needsReposition) s.panel.style.visibility = "collapse";
                continue;
            }

            const tm = currentTeammates[i];
            if (needsReposition) {
                const angle = (-Math.PI / 2) + (i * (2 * Math.PI / count));
                const px = Math.round(centerX + Math.cos(angle) * r - cardW / 2);
                const py = Math.round(centerY + Math.sin(angle) * r - cardH / 2);
                s.panel.style.visibility = "visible";
                s.panel.style.position = px + "px " + py + "px 0px";
            }

            // Only touch Panorama setters when values actually changed!
            if (s.lastHero !== tm.hero) {
                s.lastHero = tm.hero;
                s.heroLabel.text = tm.hero;
                s.fallback.text = tm.hero.slice(0, 2).toUpperCase();
            }
            if (s.lastName !== tm.name) {
                s.lastName = tm.name;
                s.nameLabel.text = tm.name;
            }
            if (s.lastIcon !== tm.icon) {
                s.lastIcon = tm.icon;
                if (tm.icon) {
                    s.portraitWrap.RemoveClass("RM_NoIcon");
                    s.portrait.SetImage(tm.icon);
                } else {
                    s.portraitWrap.AddClass("RM_NoIcon");
                }
            }

            const saved = isPlayerSaved(tm.name);
            s.panel.SetHasClass("RM_Muted", !!tm.muted);
            s.panel.SetHasClass("RM_Speaking", !!tm.speaking && !tm.muted);
            s.panel.SetHasClass("RM_Saved", saved);
            s.panel.SetHasClass("RM_Disabled", !tm.canMute);

            let stateText = tm.isDemo ? "DEMO SLOT" : "VOICE ON";
            if (tm.muted) stateText = saved ? "MUTED • SAVED" : "MUTED";
            else if (tm.speaking) stateText = "SPEAKING";
            else if (saved) stateText = "IN AUTOMUTE";

            if (s.lastState !== stateText) {
                s.lastState = stateText;
                s.stateLabel.text = stateText;
            }
        }
        lastPositionedCount = count;

        if (hoveredSlotIndex === -1) updateHubStatusDefault();

        if (isValid(muteSpeakerBtn) && isValid(muteSpeakerLabel)) {
            if (count === 0) {
                muteSpeakerBtn.RemoveClass("RM_HasSpeaker");
                muteSpeakerLabel.text = sandboxDemoMode ? "HIDE DEMO" : "TEST LAYOUT";
            } else {
                const hasRecent = !!(lastSpeaker && (nowMs() - lastSpeaker.timestampMs) <= CONFIG.LAST_SPEAKER_WINDOW_MS);
                muteSpeakerBtn.SetHasClass("RM_HasSpeaker", hasRecent);
                muteSpeakerLabel.text = hasRecent ? ("MUTE " + lastSpeaker.hero.slice(0, 9).toUpperCase()) : "MUTE SPEAKER";
            }
        }

        if (isValid(muteAllBtn) && isValid(muteAllLabel)) {
            const allMuted = count > 0 && currentTeammates.every(t => t.muted);
            muteAllBtn.SetHasClass("RM_AllMutedActive", allMuted);
            muteAllLabel.text = allMuted ? "UNMUTE ALL" : "MUTE ALL";
            muteAllBtn.style.visibility = count > 0 ? "visible" : "collapse";
        }
    }

    function openWheel() {
        if (wheelOpen || !isValid(wheelContainer)) return;
        wheelOpen = true;
        hoveredSlotIndex = -1;
        sectorSelectedIndex = -1;
        wheelContainer.hittestchildren = true;
        refreshRosterCache(true);
        sampleSpeakingFast();
        lastPositionedCount = -1;
        updateWheelCards();
        wheelContainer.AddClass("RM_Visible");
        if (releaseToMute && sectorTimer === null) {
            sectorTimer = $.Schedule(CONFIG.SECTOR_POLL_SEC, tickSectorCursor);
        }
    }

    function closeWheel(fromRelease) {
        if (!wheelOpen || !isValid(wheelContainer)) return;
        if (sectorTimer !== null) {
            try { $.CancelScheduled(sectorTimer); } catch (_) {}
            sectorTimer = null;
        }
        const targetIdx = hoveredSlotIndex >= 0 ? hoveredSlotIndex : sectorSelectedIndex;
        if (fromRelease && releaseToMute && !listOpen && targetIdx >= 0 && currentTeammates[targetIdx]) {
            toggleTeammateMute(currentTeammates[targetIdx]);
        }
        wheelOpen = false;
        hoveredSlotIndex = -1;
        sectorSelectedIndex = -1;
        setListOpen(false);
        wheelContainer.hittestchildren = false;
        wheelContainer.RemoveClass("RM_Visible");
    }

    function checkTriggerState() {
        if (!isValid(overlayRoot)) {
            buildUI();
            return;
        }
        const blocked = isBlockingMenuOpen();
        const typingInBox = listOpen && isValid(ioEntry) && !!ioEntry.BHasKeyFocus?.();
        const held = (!blocked && isTriggerHeld()) || (!blocked && typingInBox);

        if (held) {
            if (triggerDownSinceMs === 0) {
                triggerDownSinceMs = nowMs();
                if (!wheelOpen) {
                    // Schedule exact wake-up after HOLD_DELAY_MS instead of fast polling
                    $.Schedule((CONFIG.HOLD_DELAY_MS + 10) / 1000.0, checkTriggerState);
                }
            } else if (!wheelOpen && (nowMs() - triggerDownSinceMs) >= CONFIG.HOLD_DELAY_MS) {
                openWheel();
            } else if (wheelOpen) {
                sampleSpeakingFast();
                updateWheelCards();
            }
        } else {
            triggerDownSinceMs = 0;
            if (wheelOpen) {
                closeWheel(!blocked);
            } else if (!blocked) {
                // Ultra-lightweight idle work: O(1) cache check + 5 cached BHasClass reads!
                refreshRosterCache(false);
                sampleSpeakingFast();
            }
        }
    }

    function heartbeat() {
        try {
            checkTriggerState();
        } catch (e) {
            log("Heartbeat error: " + e);
        }
        $.Schedule(wheelOpen ? CONFIG.OPEN_POLL_SEC : CONFIG.IDLE_POLL_SEC, heartbeat);
    }

    $.Schedule(0.6, () => {
        buildUI();
        refreshRosterCache(true);
        heartbeat();
    });
})();
