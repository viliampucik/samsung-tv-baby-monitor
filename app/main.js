// The Baby Monitor app: live video from the camera, one small panel, and the keys. ES5 only: the TV's browser engine dates from about 2013.
// camera.js reads the stream and measures it, thread.js runs it in the background, player.js shows it, motor.js moves the camera. There is no other program behind this page.
(function () {
	var onTv = typeof Common !== 'undefined' && !!Common.API;
	var widget = onTv ? new Common.API.Widget() : null, plugin = onTv ? new Common.API.Plugin() : null;
	var K = onTv ? new Common.API.TVKeyValue() : { KEY_UP: 38, KEY_DOWN: 40, KEY_LEFT: 37, KEY_RIGHT: 39, KEY_ENTER: 13, KEY_RETURN: 27, KEY_RED: 112, KEY_GREEN: 113, KEY_YELLOW: 114, KEY_BLUE: 115 };
	var FOLDER = 'BabyMonitor', SHOWN_FOLDER = '/mtd_down/common/BabyMonitor/', ADDRESS_FILE = 'camera.txt', SETTINGS_FILE = 'settings.txt';
	var STALE_MS = 2500, BAD_MS = 60000;                    // no new picture for this long: say so; say why
	var BEHIND_MS = 3500, NOT_BEHIND_MS = 3000;
	var UNSEEN_MS = 15000;                                  // started hidden and never shown: begin anyway
	var HIDDEN_MS = 5000;                                   // hidden by the TV for this long: stop the camera
	var NOTHING_MS = 7000, SLOWLY_MS = 20000, QUICK = 3;    // video arrives for this long and nothing moves (normal are 2 to 4 s): a new player, after the third one more slowly
	var STUCK_MS = 12000;                                   // the same once there has been a picture. It is lost with the player, so wait longer
	var TIP_MS = 5000, HELP_MS = 30000, CAMERA_MS = 10000, PEEK_MS = 3000;
	var PLACES = ['bottom', 'bottom left', 'top left', 'top', 'top right', 'bottom right'], // clockwise, the way RIGHT goes
		 LONG = [10, 30, 60], SHORT = [5, 10, 20]; // minutes
	var SECONDS = 3700;                                     // of sound that are remembered: a little more than an hour
	var clock = Camera.clock, panel = $('panel'), field = $('address');
	var saved = { line: 20, place: 0, history: 1, hidden: false }, savedText = '', saveTimer = null;
	var address = '', noFile = false, fileTrouble = '', camera = null, player = null, video = null, motor = null;
	var closed = false, kept = false, movedAt = 0, goodAt = 0, startedAt = clock(), live = false, stale = 0, behind = false, restartAt = 0, half = false; // kept: there is a picture on the screen
	var heard = new Uint8Array(SECONDS), heardAt = [];      // the loudest level in each second, and which second that was
	var mode = 'live', tip = '', tipUntil = 0, helpTimer = null, cameraTimer = null, peekUntil = 0, ends = {};
	var settings = null;                                    // while the address screen is open
	var arrivesAt = 0, tries = 0; // since when video arrives without a picture, and how many new players that has cost
	var unseen = 0;                                         // since when the app waits to be shown for the first time
	var asleep = false, hideTimer = null;                   // asleep: the TV has hidden the app, and the camera is stopped

	function $(id) { return document.getElementById(id); }
	function show(id, on, as) { var s = $(id).style, v = on ? as || 'block' : 'none'; if (s.display !== v) s.display = v; }
	function text(e, value) { if (e.textContent !== value) e.textContent = value; }
	function add(parent, tag, name, value) { var e = document.createElement(tag); if (name) e.className = name; if (value !== undefined) e.appendChild(document.createTextNode(value)); parent.appendChild(e); return e; }

	// ---- what the app remembers: two small text files in its own folder. In a browser on the computer: its own storage ----
	var unread = false;                                     // the last read failed: the file may well hold something
	function read(name) { // '' if there is no such file: for a missing file the TV gives either nothing or an empty text
		var files, handle, value = '';
		unread = false;
		if (!onTv) try { return localStorage.getItem(name) || ''; } catch (e) { return ''; }
		try { files = new FileSystem(); handle = files.openCommonFile(FOLDER + '/' + name, 'r'); if (handle) { value = handle.readAll(); files.closeCommonFile(handle); } } catch (e2) { unread = true; }
		return value ? String(value) : '';
	}
	function write(name, value) { // true only if the file really holds it afterwards
		var files, handle, now;
		try {
			if (!onTv) { if (!localStorage.getItem('readonly')) localStorage.setItem(name, value); }
			else {
				files = new FileSystem();
				if (!files.isValidCommonPath(FOLDER)) files.createCommonDir(FOLDER);
				handle = files.openCommonFile(FOLDER + '/' + name, 'w');
				if (!handle) { files.createCommonDir(FOLDER); handle = files.openCommonFile(FOLDER + '/' + name, 'w'); }
				if (handle) { handle.writeAll(value); files.closeCommonFile(handle); }
			}
		} catch (e) {}
		now = read(name);
		return now !== '' && now.replace(/\s+/g, '') === value.replace(/\s+/g, '');
	}
	function remember() { // only when something changed, and not for every step of a held key
		clearTimeout(saveTimer);
		saveTimer = setTimeout(rememberNow, 2000);
	}
	function rememberNow() {
		var value = JSON.stringify(saved);
		clearTimeout(saveTimer); saveTimer = null;
		if (value !== savedText && write(SETTINGS_FILE, value)) savedText = value;
	}
	function recall() {
		var old = null;
		try { old = JSON.parse(read(SETTINGS_FILE)); } catch (e) {}
		function number(name, most) { if (old && typeof old[name] === 'number' && old[name] >= 0 && old[name] <= most) saved[name] = Math.floor(old[name]); }
		number('line', 100); number('place', PLACES.length - 1); number('history', LONG.length - 1);
		if (old) saved.hidden = old.hidden === true;
		savedText = JSON.stringify(saved);
	}
	function readAddress() { // { address, trouble }: never throws, whatever is in the file
		var value = read(ADDRESS_FILE) || read(ADDRESS_FILE); // twice: an address that is there must not be taken for missing, since the next line would delete it
		noFile = false;
		if (unread) return { address: '', typed: '', trouble: 'it could not be read' };
		noFile = value === '' && !write(ADDRESS_FILE, '\n'); // make it, empty but for a line end: whoever fills it over SSH needs no thought about folders, owners and permissions
		value = value.replace(/^\uFEFF/, '');
		if (!/\S/.test(value)) return { address: '', typed: '', trouble: '' };
		try { return { address: Camera.understand(value), typed: value.replace(/\s+/g, ''), trouble: '' }; } catch (e) { return { address: '', typed: value.replace(/\s+/g, '').slice(0, 1000), trouble: e.message }; }
	}

	function findAddress() {
		var file = readAddress();
		address = file.address; fileTrouble = file.trouble && ADDRESS_FILE + ': ' + file.trouble;
		if (unread) setTimeout(function () { if (closed || address) return; findAddress(); if (address) restart(); }, 5000);
	}

	// ---- the video ----
	function start() { // open the camera with the address in use
		if (camera) camera.close();
		camera = null; restartAt = 0; arrivesAt = 0;
		if (closed || asleep) return;
		jot('camera opened');
		camera = Thread.open(address, saved.line, { setup: function (list) { arrivesAt = clock(); jot('stream arrives, player starts. TV source ' + source()); player.start(list); }, piece: function (kind, data) { player.piece(kind, data); }, level: hear, broken: function () { jot('background thread stopped'); start(); } });
	}
	function restart() { // from the beginning, for example with a new address: the old picture must not stay
		kept = false; startedAt = clock();
		player.stop(); start(); tick();
	}
	// ---- the start log ----
	// How the app started: when the TV showed it, when the stream and the picture came. It stays in memory, and goes to a small file only if the start went wrong: a
	// good start writes nothing to the TV's flash. Never the camera's address: it holds a token.
	var LOG_FILE = 'start-log.txt', VERSION = '0.6.3', LATE_MS = 25000; // no picture for this long after the TV has shown the app: that is a fault too
	var faulty = false, pictured = false, away = false, shownAt = clock(); // pictured: there has been a picture since the app started. away: the TV is hiding the app or switching off
	var notes = [], seen = {}, notesDue = false, wroteAt = -5000, writes = 0, earlier = null, lastSource = null, lastTrouble = '', appAt = clock(), appDate = String(new Date());
	function jot(value) {
		if (!onTv || notes.length >= 100) return;
		notes.push(((clock() - appAt) / 1000).toFixed(1) + ' ' + String(value).replace(/https?:\S+/g, '(address)').replace(/token=\S+/g, '(token)'));
		notesDue = true;
	}
	function videoSays(name) { seen[name] = (seen[name] || 0) + 1; if (!kept && seen[name] <= 3) jot('video says ' + name); }
	function saveNotes(now) { // only after a fault, and then few writes. The three faulty starts before this one stay in the file
		if (!onTv || !faulty || !notesDue || writes >= 8 || !now && clock() - wroteAt < 5000) return;
		if (earlier === null) earlier = read(LOG_FILE).split(/^(?==== )/m).filter(function (one) { return /^===/.test(one); }).slice(-3).join('');
		notesDue = false; wroteAt = clock(); writes++;
		write(LOG_FILE, earlier + '=== start, version ' + VERSION + ", the TV's clock said " + appDate + '\n' + notes.join('\n') + '\n');
	}
	function source() { try { return $('pluginObjectTVMW').GetSource(); } catch (e) { return '?' + e.name; } } // 43: apps. 35: seen while live TV was on
	function page() { return document.webkitVisibilityState || document.visibilityState || '?'; }
	function playerState() {
		var v = video, b = v.buffered, parts = [], i, n = camera ? camera.numbers() : { fps: 0, mbps: 0 }, s = player.source;
		for (i = 0; b && i < b.length; i++) parts.push(b.start(i).toFixed(2) + '-' + b.end(i).toFixed(2));
		return 'TV source ' + source() + ', page ' + page() + ', video: ready ' + v.readyState + ' network ' + v.networkState + ' at ' + v.currentTime.toFixed(2) + (v.paused ? ' paused' : ' not paused') + (v.seeking ? ' seeking' : '') + ' error ' + (v.error ? v.error.code : 'none') +
			' size ' + v.videoWidth + 'x' + v.videoHeight + ' buffered [' + parts.join(' ') + '], media ' + (s ? s.readyState : 'none') + ', player: ' + (player.open ? 'open' : 'not open') + (player.playing ? ' playing' : ' not playing') + ' pieces ' + player.pieces +
			', stream ' + n.mbps.toFixed(1) + ' Mb/s ' + n.fps.toFixed(0) + ' fps';
	}
	function watchSource() { // until there is a picture
		var now = source();
		if (!pictured && !faulty && !badAddress() && clock() - shownAt > LATE_MS) { faulty = true; jot('LATE. ' + playerState()); }
		if (now !== lastSource) { lastSource = now; jot('TV source ' + now); }
		if (camera && camera.trouble !== lastTrouble) { lastTrouble = camera.trouble; jot('camera: ' + (lastTrouble || 'fine')); }
	}
	function again() { // video arrives, but no picture moves and the player reports no error: begin again with a new player
		var began = startedAt;
		tries++; faulty = true;
		jot('STUCK. ' + playerState()); jot('new player, number ' + tries);
		restart(); startedAt = began; // the message goes on saying what is wrong
	}
	function hear(level, when) {
		var second = Math.floor(when / 1000), i = second % SECONDS;
		if (second < 0) return;
		if (heardAt[i] !== second) { heardAt[i] = second; heard[i] = Math.round(level); } else if (level > heard[i]) heard[i] = Math.round(level);
	}
	function moved() { movedAt = clock(); arrivesAt = 0; if (!kept) { jot('PICTURE ' + (tries ? 'after ' + tries + (tries > 1 ? ' new players' : ' new player') : 'without help') + '. ' + playerState()); tries = 0; pictured = true; } if (!kept || stale) { kept = true; tick(); } }
	function failed(why) { if (!pictured && !away) faulty = true; jot('the player gave up: ' + why + '. ' + playerState()); kept = false; arrivesAt = 0; startedAt = clock(); if (camera) camera.close(); camera = null; restartAt = clock() + 1000; tick(); } // the TV's player gave up and holds no picture any more

	// ---- is it live? ----
	function age(ms) { var s = Math.round(ms / 1000); return s < 120 ? s + ' s' : Math.floor(s / 60) + ' min'; }
	function badAddress() { return !!fileTrouble || !!camera && /^(unset|refused|path|novideo)$/.test(camera.trouble); } // waiting will not help: offer the address screen
	function reason() { return (fileTrouble || Camera.TROUBLE[camera && camera.trouble || 'silent']).replace(/\.$/, ''); }
	function tick(quick) { // quick: every second time the panel is not drawn again
		var time = clock(), numbers, arrived, word, wait, allowed;
		if (closed || asleep) return;
		if (restartAt && time >= restartAt) start();
		if (onTv && quick !== true) { if (!kept) watchSource(); saveNotes(); }
		numbers = camera ? camera.numbers() : { fps: 0, mbps: 0, age: -1 };
		arrived = numbers.age < 0 ? 0 : time - numbers.age;
		if (kept) arrivesAt = time - movedAt > STALE_MS && numbers.age >= 0 && numbers.age < STALE_MS ? arrivesAt || time : 0;
		allowed = kept ? STUCK_MS : tries > QUICK ? SLOWLY_MS : NOTHING_MS;
		if (onTv && arrivesAt && time - arrivesAt > allowed) return again();
		live = kept && time - movedAt < STALE_MS && time - arrived < STALE_MS;
		if (live) { goodAt = Math.min(movedAt, arrived); stale = 0; } else stale = kept ? time - goodAt : 0;
		if (live && camera) { wait = player.ahead() * 1000 + camera.lag(); behind = wait > (behind ? NOT_BEHIND_MS : BEHIND_MS) ? wait : 0; } else behind = 0;
		// An old picture must never look live, so it is dimmed and its age is counted. Without any picture the screen is dark and says why.
		show('dim', kept && !live); show('cover', !kept);
		if (!kept) {
			wait = time - startedAt;
			word = badAddress() ? (camera && camera.trouble === 'unset' && !fileTrouble ? 'No camera address yet.' : reason() + '.') + ' Press OK or BLUE (Enter or F4) to set the address.' : camera && camera.trouble || wait > 15000 ? reason() + '. Trying again ...' : 'Connecting to the camera ...';
			text($('message'), word);
		}
		label(time);
		if (peekUntil && time > peekUntil) peekUntil = 0;
		if (quick !== true) paint(numbers);
	}
	function label(time) { // one line at the top: the age of an old picture, or else a hint for a few seconds
		var old = kept && !live, late = behind && saved.hidden, bad = old && stale >= BAD_MS, on = !settings && mode !== 'help' && (old || late || time < tipUntil); // late: otherwise the panel says it
		show('label', on);
		if (!on) return;
		$('label').className = bad ? 'bad' : old || late ? '' : 'tip';
		text($('label').firstChild, late && !old ? 'Picture is ' + Math.round(behind / 1000) + ' s behind' : !old ? tip : 'Not live: picture is ' + age(stale) + ' old' + (bad ? '. ' + reason() + (badAddress() ? '. Press OK or Enter' : '') : ''));
	}
	function hint(value, ms) { tip = value; tipUntil = clock() + (ms || TIP_MS); label(clock()); }

	// ---- the panel ----
	function paint(numbers) {
		var place = PLACES[saved.place], long = place === 'bottom' || place === 'top', w = long ? 1848 : 450, h = long ? 168 : 288, on = !settings && (!saved.hidden || peekUntil > 0), g, word, colour;
		show('panel', on);
		if (!on) return;
		if (panel.width !== w || panel.height !== h) { panel.width = w; panel.height = h; }
		panel.style.left = (/right/.test(place) ? 1434 : 36) + 'px'; panel.style.top = (/top/.test(place) ? 78 : 1044 - h) + 'px'; // the camera writes its own text above 78
		word = mode === 'camera' ? 'Camera' : !live ? kept ? 'Reconnecting' : badAddress() ? 'No camera' : 'Connecting' : behind ? Math.round(behind / 1000) + ' s behind' : saved.line === 0 ? 'Always on' : camera.playing ? 'Playing' : 'Quiet';
		colour = mode === 'camera' ? '#ffeb3b' : !live || behind ? '#ffb300' : '#fff';
		g = panel.getContext('2d');
		g.clearRect(0, 0, w, h);
		g.fillStyle = 'rgba(15, 17, 20, 0.7)'; round(g, 0, 0, w, h, 15);
		numbers = numbers || (camera ? camera.numbers() : { fps: 0, mbps: 0 });
		numbers = [numbers.mbps.toFixed(1) + ' Mb/s', Math.round(numbers.fps) + ' fps'];
		if (long) {
			state(g, 21, 42, word, colour, 150);
			write2(g, numbers[0], 21, 87, 26, '#ccc'); write2(g, numbers[1], 21, 126, 26, '#ccc');
			graph(g, 174, 18, 1608, 108, LONG[saved.history], [1, 5, 10][saved.history], false);
		} else {
			state(g, 21, 33, word, colour, 180);
			write2(g, numbers.join(' \u00b7 '), 429, 33, 26, '#ccc', 'right');
			graph(g, 21, 69, 366, 174, SHORT[saved.history], [1, 2, 5][saved.history], true);
		}
	}
	function round(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); g.fill(); }
	function write2(g, value, x, y, size, colour, align, bold) { g.font = (bold ? 'bold ' : '') + size + 'px sans-serif'; g.textAlign = align || 'left'; g.textBaseline = 'middle'; g.fillStyle = colour; g.fillText(value, x, y); }
	function state(g, x, y, word, colour, most) {
		var size = 28;
		g.fillStyle = live ? '#66e08a' : '#ffb300'; g.beginPath(); g.arc(x + 8, y, 8, 0, 7); g.fill();
		do g.font = 'bold ' + size + 'px sans-serif'; while (g.measureText(word).width > most - 24 && --size > 16);
		write2(g, word, x + 24, y, size, colour, 'left', true);
	}
	function graph(g, x, y, w, h, minutes, every, all) {
		var columns = w / 3, span = minutes * 60 / columns, time = clock() / 1000, newest = Math.floor(time / span), i, k, s, from, to, level, value, last = -1, lastAt = 0, open = false, at, big;
		// Each column is 3 wide and shows the loudest moment of its time. The columns keep their times while they move, so the graph does not flicker.
		g.fillStyle = 'rgba(255, 122, 26, 0.85)'; g.beginPath();
		function end(right) { if (open) { g.lineTo(right, y + h); g.closePath(); g.fill(); g.beginPath(); open = false; } }
		for (i = 0; i < columns; i++) { // the last one is now, and still growing
			from = (newest - columns + 1 + i) * span; to = Math.max(Math.floor(from) + 1, Math.ceil(from + span)); level = -1;
			for (s = Math.max(0, Math.floor(from)); s < to; s++) if (heardAt[k = s % SECONDS] === s && heard[k] > level) level = heard[k];
			if (level >= 0) { last = level; lastAt = to; } else if (last >= 0 && from - lastAt < 3) level = last; // a short break is no gap
			at = x + i * 3;
			if (level < 0) { end(at); continue; }
			value = y + h - h * level / 100;
			if (!open) { g.moveTo(at, y + h); open = true; }
			g.lineTo(at, value); g.lineTo(at + 3, value);
		}
		end(x + w);
		for (k = 0; k <= minutes; k++) { // the minutes
			big = k % every === 0; at = Math.round(x + w - w * k / minutes);
			g.fillStyle = big ? 'rgba(255, 255, 255, 0.45)' : 'rgba(255, 255, 255, 0.18)'; g.fillRect(at - 1, y, 3, h + (big ? 8 : 0));
			if (big) write2(g, k ? '-' + k : 'now', k === 0 ? x + w : k === minutes ? x : at, y + h + 23, 22, '#ddd', k === 0 ? 'right' : k === minutes ? 'left' : 'center');
		}
		for (k = 0; k <= 100; k += 25) { // the levels
			value = Math.round(y + h - h * k / 100);
			g.fillStyle = 'rgba(255, 255, 255, 0.5)'; g.fillRect(x, value - 1, w, 3);
			if (all || k % 50 === 0) write2(g, String(k), x + w + 12, value, 21, '#ddd');
		}
		value = Math.round(y + h - h * saved.line / 100); // the user's line: quieter sound is not played
		g.fillStyle = '#ffeb3b';
		for (k = 0; k < w; k += 21) g.fillRect(x + k, value - 2, Math.min(12, w - k), 5);
		s = saved.line ? String(saved.line) : 'always on'; g.font = 'bold 22px sans-serif'; at = g.measureText(s).width; value = Math.max(y, value - 30);
		g.fillStyle = 'rgba(0, 0, 0, 0.75)'; g.fillRect(x + 6, value, at + 12, 27);
		write2(g, s, x + 12, value + 14, 22, '#ffeb3b', 'left', true);
	}

	// ---- what the keys do: this table is also the help card ----
	var LIVE = [
		{ keys: ['up', 'down'], remote: 'Up, Down', usb: 'Up, Down', text: 'Sound line: only louder sound is played', run: function (k) { saved.line = Math.max(0, Math.min(100, saved.line + (k === 'up' ? 5 : -5))); if (camera) camera.setGate(saved.line); changed(); } },
		{ keys: ['left', 'right'], remote: 'Left, Right', usb: 'Left, Right', text: 'Move the panel around the screen', run: function (k) { saved.place = (saved.place + (k === 'right' ? 1 : PLACES.length - 1)) % PLACES.length; changed(); } },
		{ keys: ['enter'], remote: 'OK', usb: 'Enter', text: 'Change the history length', run: function () { if (!live && badAddress()) return openSettings(); saved.history = (saved.history + 1) % LONG.length; changed(); } },
		{ keys: ['red', 'info'], remote: 'Red, Info', colour: '#e24b4a', usb: 'F1', text: 'This help', run: function () { openHelp(); } },
		{ keys: ['green'], remote: 'Green', colour: '#4caf50', usb: 'F2', text: 'Hide or show the panel', run: function () { saved.hidden = !saved.hidden; peekUntil = 0; remember(); paint(); } },
		{ keys: ['yellow'], remote: 'Yellow', colour: '#ffd43b', usb: 'F3', text: 'Move the camera', run: function () { openCamera(); } },
		{ keys: ['blue'], remote: 'Blue', colour: '#4a90e2', usb: 'F4', text: 'Camera address', run: function () { openSettings(); } },
		{ keys: ['back', 'exit'], remote: 'Return, Exit', usb: 'Esc', text: 'Close the app', run: function () { close(); } }
	];
	var CAMERA = [
		{ keys: ['up', 'down', 'left', 'right'], remote: 'Arrows', usb: 'Arrows', text: 'Move the camera one step', run: function (k) { if (motor.move(k)) edges(k); } },
		LIVE[3], LIVE[4],
		{ keys: ['yellow', 'back'], remote: 'Yellow, Return', colour: '#ffd43b', usb: 'F3, Esc', text: 'Back to the sound line', run: function () { leaveCamera(); } },
		{ keys: ['blue'], remote: 'Blue', colour: '#4a90e2', usb: 'F4', text: 'Camera address', run: function () { leaveCamera(); openSettings(); } },
		{ keys: ['exit'], remote: 'Exit', usb: '', text: 'Close the app', run: function () { close(); } }
	];
	function changed() { if (saved.hidden) peekUntil = clock() + PEEK_MS; remember(); paint(); }
	function act(name) {
		var table = motor ? CAMERA : LIVE, i;
		if (mode === 'help') return closeHelp(); // any key closes it, and does nothing else
		if (motor) cameraTimer = later(cameraTimer, leaveCamera, CAMERA_MS);
		for (i = 0; i < table.length; i++) if (table[i].keys.indexOf(name) >= 0) return table[i].run(name);
		hint('Help: RED or F1');
	}
	function later(timer, what, ms) { clearTimeout(timer); return setTimeout(what, ms); }
	function openHelp() {
		var card = $('help'), table, row;
		card.innerHTML = ''; table = add(card, 'table'); row = add(table, 'tr');
		['Remote', 'USB keyboard', ''].forEach(function (t) { add(row, 'th', '', t); });
		(motor ? CAMERA : LIVE).forEach(function (one) {
			var cell; row = add(table, 'tr'); cell = add(row, 'td');
			if (one.colour) add(cell, 'i').style.background = one.colour;
			cell.appendChild(document.createTextNode(one.remote)); add(row, 'td', '', one.usb); add(row, 'td', '', one.text);
		});
		add(card, 'p', '', 'Any key closes this');
		clearTimeout(cameraTimer);
		mode = 'help'; show('help', true); label(clock());
		helpTimer = later(helpTimer, closeHelp, HELP_MS);
	}
	function closeHelp() { clearTimeout(helpTimer); mode = motor ? 'camera' : 'live'; show('help', false); if (motor) cameraTimer = later(cameraTimer, leaveCamera, CAMERA_MS); tick(); }

	// ---- moving the camera ----
	function openCamera() {
		ends = {}; motor = new Motor(address, { ends: function (which) { ends = which; edges(''); }, failed: function (why) { hint(why); } });
		mode = 'camera'; cameraTimer = later(cameraTimer, leaveCamera, CAMERA_MS);
		edges(''); show('edges', true); hint('Arrows move the camera. RETURN or Esc: done'); paint();
	}
	function leaveCamera() { if (!motor) return; clearTimeout(cameraTimer); motor.close(); motor = null; if (mode === 'camera') mode = 'live'; show('edges', false); tipUntil = 0; tick(); }
	function edges(pressed) { // an arrow at each edge of the screen; grey where the camera cannot go further, thick for the last press
		var g = $('edges').getContext('2d'), lines = { up: [918, 234, 960, 192, 1002, 234], down: [918, 798, 960, 840, 1002, 798], left: [96, 438, 54, 480, 96, 522], right: [1824, 438, 1866, 480, 1824, 522] }, way, p;
		g.clearRect(0, 0, 1920, 1080); g.lineCap = g.lineJoin = 'round';
		for (way in lines) {
			p = lines[way]; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(p[2], p[3]); g.lineTo(p[4], p[5]);
			g.strokeStyle = 'rgba(0, 0, 0, 0.6)'; g.lineWidth = way === pressed ? 26 : 18; g.stroke();
			g.strokeStyle = ends[way] ? '#888' : '#ffeb3b'; g.lineWidth = way === pressed ? 18 : 11; g.stroke();
		}
	}

	// ---- the USB keyboard ----
	// In the live view the TV passes its arrows, Enter, Esc and F1 to F4 on as keys of the remote. Letters come only after Samsung's own text input has switched
	// them on for this app. That is part of its official text input (Common/IME_XT9), loaded when the address screen is opened for the first time.
	// The switch must only be changed while no key is down: the TV never hears that a key was let go if it was pressed before the change, and then repeats it
	// for ever. And it must be off before the app closes: on 27 December 2026 the TV's main program crashed when a key came after an app had closed with it on.
	var letters = false, wanted = false, held = {}, heldTimer = null, downAt = 0, afterwards = [], loading = false;
	function down(code) { held[code] = true; downAt = clock(); heldTimer = later(heldTimer, function () { held = {}; free(); }, 1500); } // a held key repeats, so after a silence it is up
	function up(code) { delete held[code]; free(); }
	function anyHeld() { for (var k in held) return true; return false; }
	function free() { var list; if (anyHeld()) return; list = afterwards; afterwards = []; list.forEach(function (f) { f(); }); }
	function whenFree(f) { afterwards.push(f); setTimeout(free, 0); }
	function flip(on) {
		var sef = window._g_ime && _g_ime.pluginSef;
		if (letters === on || !sef) return;
		if (on) letters = true;
		try { sef.Execute('SetGrabKeyboard', on ? 1 : 0, 0); } catch (e) {}
		if (!on) letters = false;
	}
	function typing(on) {
		wanted = on;
		if (!onTv) return;
		if (on && !window._g_ime) {
			if (loading) return;
			loading = true;
			var s = document.createElement('script');
			s.onload = function () { loading = false; typing(wanted); };
			s.onerror = function () { loading = false; };
			s.src = document.getElementsByTagName('script')[0].src.replace(/API\/Widget\.js.*$/, '') + 'IME_XT9/ime.js';
			document.body.appendChild(s);
			return;
		}
		whenFree(function () { flip(wanted && !closed); });
	}

	// ---- the camera's address ----
	var ROWS = ['1234567890.:/-_'.split(''), 'qwertyuiop?=&%~'.split(''), 'asdfghjkl+,;@!*'.split(''), 'zxcvbnm'.split('').concat('Shift', 'Left', 'Right', 'Delete')];
	function rows() { return ROWS.concat([settings.anyway ? ['Test and save', 'Save anyway', 'Cancel'] : ['Test and save', 'Cancel']]); }
	function openSettings() {
		var file = readAddress(), other = file.address && file.address !== address;
		tipUntil = 0; settings = { inField: true, row: 4, col: 0, shift: false, stop: null, anyway: false };
		field.value = file.typed || address;
		field.selectionStart = field.selectionEnd = field.value.length;
		text($('where'), noFile ? 'The TV did not let the app make the file ' + SHOWN_FOLDER + ADDRESS_FILE + '.' : 'Easier over SSH: write the address into the file ' + SHOWN_FOLDER + ADDRESS_FILE + ', then open this screen again.');
		text($('hint'), 'Arrows: through the address and on to the keys.  OK or Enter in the address: test and save.  BLUE, F4, RETURN or Esc: leave.  USB keyboard: just type.');
		note(file.trouble ? 'The address in ' + ADDRESS_FILE + ' cannot be used: ' + file.trouble : other ? 'This address was put in ' + ADDRESS_FILE + ' and is not in use yet. Enter or OK tests it and uses it.' : '');
		drawKeys(); show('settings', true); show('panel', false); show('label', false); field.focus(); typing(true);
	}
	function leaveSettings() {
		if (!settings) return;
		if (settings.stop) settings.stop();
		settings = null; show('settings', false); field.blur(); $('anchor').focus(); typing(false); tick();
	}
	function note(value) { text($('note'), value); }
	function drawKeys() {
		var box = $('keys'), list = rows();
		box.innerHTML = ''; field.className = settings.inField ? 'on' : '';
		list.forEach(function (row, r) {
			var line = add(box, 'div');
			row.forEach(function (key, c) {
				var e = add(line, 'span', (r === 4 ? 'button' : key.length > 1 ? 'wide' : '') + (!settings.inField && r === settings.row && c === settings.col ? ' on' : ''), settings.shift && key.length === 1 ? key.toUpperCase() : key);
				e.onmousedown = function (event) { event.preventDefault(); }; // the cursor stays in the field
				e.onclick = function () { if (!settings || settings.stop && key !== 'Cancel') return; settings.inField = false; settings.row = r; settings.col = c; press(); };
			});
		});
	}
	function insert(letter) { // at the cursor, in place of what is selected
		var a = field.selectionStart, b = field.selectionEnd;
		if (field.value.length >= 1000 && a === b) return;
		field.value = field.value.slice(0, a) + letter + field.value.slice(b); field.selectionStart = field.selectionEnd = a + letter.length; edited();
	}
	function remove() { var a = field.selectionStart, b = field.selectionEnd; if (a === b) a = Math.max(0, a - 1); field.value = field.value.slice(0, a) + field.value.slice(b); field.selectionStart = field.selectionEnd = a; edited(); }
	function area(inField) { if (settings.inField !== inField) { settings.inField = inField; drawKeys(); } }
	function perLine() { // letters in a full line: they are all equally wide, and lines break anywhere
		var probe = add($('settings'), 'span', '', new Array(101).join('m')), look = getComputedStyle(field), n;
		probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap'; probe.style.fontFamily = look.fontFamily; probe.style.fontSize = look.fontSize;
		n = Math.floor((field.clientWidth - parseFloat(look.paddingLeft) - parseFloat(look.paddingRight)) / (probe.getBoundingClientRect().width / 100));
		probe.parentNode.removeChild(probe);
		return Math.max(1, n);
	}
	function lineStep(by) { // false at the first or last line: there the arrows lead out of the address
		var per = perLine(), at = field.selectionStart, last = Math.floor(Math.max(0, field.value.length - 1) / per), from = Math.min(last, Math.floor(at / per)), line = from + by;
		if (line < 0 || line > last) return false;
		field.selectionStart = field.selectionEnd = Math.min(field.value.length, line * per + at - from * per);
		return true;
	}
	function step(by) { var at = Math.max(0, Math.min(field.value.length, field.selectionStart + by)); field.selectionStart = field.selectionEnd = at; }
	function edited() { // what was tested or offered was what stood there before
		if (settings.stop) { settings.stop(); settings.stop = null; note(''); }
		if (settings.anyway) { settings.anyway = false; settings.col = 0; drawKeys(); }
	}
	function press() {
		var key = rows()[settings.row][settings.col];
		if (key === 'Shift') settings.shift = !settings.shift;
		else if (key === 'Left') step(-1); else if (key === 'Right') step(1); else if (key === 'Delete') remove();
		else if (key === 'Cancel') return leaveSettings();
		else if (key === 'Test and save') return save(false);
		else if (key === 'Save anyway') return save(true);
		else insert(settings.shift ? key.toUpperCase() : key);
		drawKeys(); field.focus();
	}
	function save(anyway) {
		var mine = settings, fresh;
		if (mine.stop) return;
		try { fresh = Camera.understand(field.value); } catch (e) { return note(e.message); }
		if (anyway) return use(fresh);
		note('Testing. This takes up to 10 seconds ...');
		mine.stop = Camera.test(fresh, function (trouble) {
			if (settings !== mine) return;
			mine.stop = null;
			if (!trouble) return use(fresh);
			mine.anyway = trouble === 'unreachable' || trouble === 'silent'; // the camera may only be switched off
			mine.row = 4; mine.col = 0; mine.inField = !mine.anyway; drawKeys();
			note('Not saved: ' + Camera.TROUBLE[trouble].replace(/^The/, 'the') + '.' + (mine.anyway ? ' If it is only switched off, choose "Save anyway".' : ''));
		});
	}
	function use(fresh) {
		var kept2 = write(ADDRESS_FILE, fresh + '\n'), same = fresh === address && live;
		address = fresh; fileTrouble = '';
		leaveSettings();
		if (!same) restart();
		if (!kept2) hint('Not saved: this address works only until the app closes', 12000);
	}
	// The address and the keys below it are one ring for the arrows of both the remote and the USB keyboard: down from the last line of the address to the
	// first row of keys, down from the buttons to the address, and up the other way round. The cursor always stays in the field, so typing works at any time.
	function settingsKey(name, usb) {
		var list = rows(), s = settings, before, down = name === 'down';
		if (name === 'back' || name === 'blue') return leaveSettings(); // BLUE and F4 open this screen and close it
		if (s.stop) return; // a test runs: only leaving stops it
		if (name.indexOf('type ') === 0) { if (usb) area(true); return insert(name.slice(5)); } // Enter after typing must save, not press a key
		if (name === 'delete') return area(true); // the field deletes by itself
		if (name === 'tab') return area(!s.inField);
		if (s.inField) {
			if (name === 'left') step(-1); else if (name === 'right') step(1); else if (name === 'enter') save(false);
			else if ((name === 'up' || down) && !lineStep(down ? 1 : -1)) { s.row = down ? 0 : list.length - 1; s.col = 0; area(false); }
			return;
		}
		if (name === 'enter') return press();
		if (name === 'up' || down) {
			before = list[s.row].length; s.row += down ? 1 : -1;
			if (s.row < 0 || s.row >= list.length) { s.row = 0; return area(true); }
			s.col = Math.round(s.col * (list[s.row].length - 1) / (before - 1)); // about the same place across
		} else if (name === 'left') s.col = (s.col + list[s.row].length - 1) % list[s.row].length;
		else if (name === 'right') s.col = (s.col + 1) % list[s.row].length;
		else return;
		drawKeys();
	}

	// ---- keys ----
	var NAMES = { KEY_UP: 'up', KEY_DOWN: 'down', KEY_LEFT: 'left', KEY_RIGHT: 'right', KEY_ENTER: 'enter', KEY_RETURN: 'back', KEY_PANEL_RETURN: 'back', KEY_EXIT: 'exit', KEY_RED: 'red', KEY_GREEN: 'green', KEY_YELLOW: 'yellow', KEY_BLUE: 'blue', KEY_INFO: 'info' };
	function remoteName(code) {
		var key;
		for (key in NAMES) if (K[key] !== undefined && code === K[key]) return NAMES[key];
		for (key = 0; key < 10; key++) if (code === (onTv ? K['KEY_' + key] : 48 + key)) return 'type ' + key;
		return '';
	}
	// Keyboard and remote share codes: "-" is EXIT, X is RETURN, l is RED. Only inputDevice tells them apart: 2 is the keyboard. In a browser on the
	// computer every key is the keyboard, and with Alt held it stands for the remote.
	function isUsb(event) { return onTv ? event.inputDevice === 2 && letters : !!settings && !event.altKey; }
	var USB = { 65361: 'left', 65362: 'up', 65363: 'right', 65364: 'down', 65289: 'tab', 65288: 'delete', 65535: 'delete' }, PC = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 9: 'tab', 8: 'delete', 46: 'delete', 115: 'blue' };
	function usbName(event) { // '' for keys that the text field handles by itself, such as Home and End
		var code = event.keyCode, name = (onTv ? USB : PC)[code];
		if (name) return event.shiftKey && name !== 'tab' && name !== 'delete' ? '' : name; // Shift and an arrow select
		if (code === 65293 || code === 65421 || !onTv && code === 13) return 'enter';
		if (code === 65307 || !onTv && code === 27) return 'back';
		if (onTv) return code >= 32 && code <= 126 ? 'type ' + String.fromCharCode(code) : '';
		return event.key && event.key.length === 1 && !event.ctrlKey && !event.metaKey ? 'type ' + event.key : '';
	}
	// These stay with the TV: volume, its menus, and the buttons on the TV itself. The other keys that the app does not use stay blocked, since a wrong
	// press on Guide or a number at night could leave the camera.
	var FOR_TV = ['KEY_VOL_UP', 'KEY_VOL_DOWN', 'KEY_MUTE', 'KEY_MENU', 'KEY_TOOLS', 'KEY_PANEL_VOL_UP', 'KEY_PANEL_VOL_DOWN', 'KEY_PANEL_CH_UP', 'KEY_PANEL_CH_DOWN', 'KEY_PANEL_SOURCE', 'KEY_PANEL_MENU', 'KEY_PANEL_ENTER'];
	// An app that the TV starts at power-on gets fewer keys than one opened from Smart Hub. The TV then acts on these by itself: Info closed the app and opened it
	// again. So the app asks for them.
	var FOR_APP = ['KEY_INFO', 'KEY_GUIDE', 'KEY_CH_UP', 'KEY_CH_DOWN', 'KEY_CHLIST', 'KEY_PRECH', 'KEY_0', 'KEY_1', 'KEY_2', 'KEY_3', 'KEY_4', 'KEY_5', 'KEY_6', 'KEY_7', 'KEY_8', 'KEY_9'];
	function isForTv(code) { return onTv && FOR_TV.some(function (name) { return code === K[name]; }); }
	document.onkeydown = function (event) {
		var usb = isUsb(event), name = usb ? usbName(event) : remoteName(event.keyCode), again, pause = clock() - downAt;
		if (!usb && isForTv(event.keyCode)) return; // for the TV, on every screen
		again = held[event.keyCode]; down(event.keyCode);
		if (closed) return event.preventDefault();
		// The TV acts on EXIT, RETURN and others by itself, even if a letter was meant, unless the page says that it has dealt with the key.
		if (name && name !== 'delete' || settings && !usb && (onTv || event.altKey)) event.preventDefault();
		// A held key repeats. That is good for typing, but it must not move the camera on and on, open and close a screen again and again, or leave a screen and then the app.
		if (again && (/^(red|info|green|yellow|blue|back|exit)$/.test(name) || name === 'enter' && !(settings && !settings.inField) || mode === 'camera' && pause < 600 && /^(up|down|left|right)$/.test(name))) return; // 600: a press counts even if the TV never said that the key was let go
		if (settings) {
			if (!usb && name === 'exit') return close();
			return settingsKey(name, usb);
		}
		if (usb) return event.preventDefault(); // the address screen has just closed, and the letters are not switched off yet
		if (name || onTv) act(name);
	};
	document.onkeyup = function (event) { up(event.keyCode); };
	field.addEventListener('mousedown', function () { if (settings) area(true); }, false);
	field.addEventListener('input', function () { if (settings) edited(); }, false);
	document.onclick = function (event) { // the pointer: a click on the picture shows the help, the next one hides it
		if (closed || settings || event.target === $('anchor')) return;
		if (mode === 'help') closeHelp(); else openHelp();
	};

	// ---- begin and end ----
	function close() {
		if (closed) return;
		if (saveTimer) rememberNow();
		if (settings && settings.stop) settings.stop();
		settings = null; closed = true;
		if (motor) motor.close();
		if (camera) camera.close();
		player.stop();
		['panel', 'label', 'help', 'settings', 'edges', 'dim'].forEach(function (id) { show(id, false); }); // nothing may look live from here on
		jot('closed'); saveNotes(true);
		text($('message'), 'Closing ...'); show('cover', true); $('anchor').focus();
		if (onTv) try { plugin.setOnScreenSaver(); } catch (e) {}
		function leave() { flip(false); if (widget) widget.sendReturnEvent(); }
		if (letters) whenFree(leave); else leave();
	}
	function gone() { flip(false); if (onTv && !closed) try { plugin.setOnScreenSaver(); } catch (e) {} closed = true; if (camera) camera.close(); } // the TV takes the page away without asking
	['pagehide', 'beforeunload', 'unload'].forEach(function (name) { window.addEventListener(name, gone, false); });
	function begin() { // also when the TV shows the app again, for example after one of its own menus
		if (settings) { field.focus(); typing(true); } else $('anchor').focus();
		if (!onTv) return;
		try { plugin.setOffScreenSaver(); } catch (e) {}
		giveKeys(); setTimeout(giveKeys, 2000); // what is asked before the TV has really shown the app may be ignored
	}
	// An app that the TV starts at power-on is not closed but hidden, and shown again later: the same page goes on. Hidden, it must not keep the camera and the
	// TV's player busy behind other apps. A short time without the screen, for example behind one of the TV's menus, does not stop the picture.
	function hidden() { away = true; jot('onHide'); flip(false); clearTimeout(hideTimer); if (!closed) hideTimer = setTimeout(sleep, HIDDEN_MS); }
	function sleep() {
		if (closed || asleep) return;
		jot('hidden for 5 s: stopped'); asleep = true; kept = false; live = false; start(); player.stop(); // start() only closes the camera now
		saveNotes(true);
		show('dim', false); show('label', false); text($('message'), 'Paused while hidden'); show('cover', true);
		try { plugin.setOnScreenSaver(); } catch (e) {}
	}
	function shown() {
		jot('onShow. TV source ' + source()); away = false; if (unseen) shownAt = clock(); unseen = 0;
		clearTimeout(hideTimer);
		if (closed) return window.location.reload(); // it was left with RETURN or EXIT: begin again
		if (asleep) { asleep = false; tries = 0; restart(); }
		begin();
	}
	function giveKeys() { // The TV handles these keys, and shows its own volume bar. Samsung's guide: "How to use the Volume OSD provided by Samsung?"
		if (closed) return;
		try { plugin.SetBannerState(1); } catch (e) {}
		FOR_APP.forEach(function (name) { if (K[name] !== undefined) try { plugin.registKey(K[name]); } catch (e) {} });
		FOR_TV.forEach(function (name) { if (K[name] !== undefined) try { plugin.unregistKey(K[name]); } catch (e) {} });
	}
	video = document.createElement('video'); video.id = 'video'; video.width = 1920; video.height = 1080; $('place').appendChild(video);
	player = new Player(video, { moved: moved, failed: failed, log: jot });
	if (onTv) 'loadstart loadedmetadata loadeddata canplay canplaythrough play playing pause waiting stalled suspend emptied error ended resize seeking seeked abort'.split(' ').forEach(function (name) { video.addEventListener(name, function () { videoSays(name); }, false); });
	jot('app starts. ' + playerState());
	recall();
	findAddress();
	if (widget) { window.onShow = shown; window.onHide = hidden; widget.sendReadyEvent(); }
	// At power-on the TV loads the app hidden, over live TV, and shows it about 4 s later. Only then does the TV's source change to the one for apps (35 becomes
	// 43). A player that starts before that may get stuck: sound levels, but no picture. So the camera is opened when the app is shown.
	if (onTv && page() === 'hidden') { asleep = true; unseen = clock() || 1; text($('message'), 'Waiting for the TV to show the app ...'); show('cover', true); jot('hidden: waiting'); }
	begin(); start(); tick(); hint('Help: RED or F1');
	setInterval(function () {
		if (unseen && !closed && (page() !== 'hidden' || clock() - unseen > UNSEEN_MS)) { jot('no onShow'); shown(); }
		if (live && player.playing) camera.late(player.ahead() * 1000); // skips to the present if the player's reserve has grown
		tick((half = !half));
	}, 500);
}());
