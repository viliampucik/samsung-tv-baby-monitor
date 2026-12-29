// Runs camera.js in a background thread (a Worker), so that drawing and keys cannot hold up the video. If the browser engine has no threads, or the thread
// does not start, stops answering or fails, the app goes on without it: then camera.js runs in the page. This file is loaded in both places. ES5 only.
var Thread = (function () {
	if (typeof document === 'undefined') return far();
	var START_MS = 4000, SILENT = 5; // how long the thread may take to start, and how many seconds it may be silent

	// ---- in the page: looks like a Camera ----
	function Far(address, gate, on) {
		var me = this, files = scripts();
		me.on = on; me.closed = false; me.state = null; me.at = 0; me.silent = 0; me.trouble = ''; me.playing = true;
		me.worker = new Worker(files.thread);
		me.worker.onmessage = function (event) { if (!me.closed) me.take(event.data); };
		me.worker.onerror = function (event) { if (event.preventDefault) event.preventDefault(); me.broken(); };
		me.worker.postMessage({ go: 'open', scripts: [files.tables, files.level, files.camera], mark: Camera.mark, clock: Camera.clock(), address: address, gate: gate });
		me.starting = setTimeout(function () { if (!me.state) me.broken(); }, START_MS);
		me.timer = setInterval(function () { if (me.state && ++me.silent > SILENT) return me.broken(); me.tell({ go: 'clock', value: Camera.clock() }); }, 1000);
	}
	var P = Far.prototype;
	P.tell = function (message) { if (!this.closed) this.worker.postMessage(message); };
	P.take = function (m) {
		var me = this;
		me.silent = 0;
		if (m.is === 'piece') me.on.piece(m.kind, m.data);
		else if (m.is === 'setup') me.on.setup(m.list, m.width, m.height);
		else if (m.is === 'state') {
			me.state = m; me.at = Camera.clock(); me.trouble = m.trouble; me.playing = m.playing;
			m.levels.forEach(function (one) { me.hear(one[0], one[1]); });
		} else if (m.is === 'failed') me.broken();
	};
	P.hear = function (level, when) { if (this.on.level) this.on.level(level, when); };
	P.numbers = function () { // the age goes on while the thread is silent: an old picture must never look live
		var s = this.state, wait = Camera.clock() - this.at;
		if (!s) return { fps: 0, mbps: 0, age: -1 };
		return { fps: wait < 2000 ? s.numbers.fps : 0, mbps: wait < 2000 ? s.numbers.mbps : 0, age: s.numbers.age < 0 ? -1 : s.numbers.age + Math.max(0, wait) };
	};
	P.lag = function () { return this.state ? this.state.lag : 0; };
	P.setGate = function (gate) { this.tell({ go: 'gate', value: gate }); };
	P.late = function (reserve) { this.tell({ go: 'late', value: reserve }); };
	P.close = function () {
		var worker = this.worker;
		if (this.closed) return;
		this.tell({ go: 'close' }); this.closed = true; clearTimeout(this.starting); clearInterval(this.timer);
		setTimeout(function () { worker.terminate(); }, 1000); // it ends by itself; this is for one that hangs
	};
	P.broken = function () { if (this.closed) return; T.usable = false; this.close(); this.on.broken(); };

	function scripts() { // the installer gives every script a new name with each version
		var all = document.getElementsByTagName('script'), found = {}, i, m;
		for (i = 0; i < all.length; i++) { m = /\/(?:aac-)?(tables|level|camera|thread)(?:-[0-9a-f]{8})?\.js$/.exec(all[i].src); if (m) found[m[1]] = all[i].src; }
		return found;
	}
	var T = {
		usable: typeof Worker !== 'undefined', Far: Far,
		open: function (address, gate, on) { // on: as for a Camera, and broken() when it has to be opened again
			if (T.usable) try { return new Far(address, gate, on); } catch (e) { T.usable = false; }
			return new Camera(address, gate, on);
		}
	};
	return T;

	// ---- in the thread ----
	function far() {
		var camera = null, levels = [], last = 0, seen = new Date().getTime(), before = 0;
		function now() { // The page's clock. The TV has only the date here, which starts in 1970 and may jump: a jump is left out, and the page corrects the rest.
			var d = new Date().getTime(), step = d - seen;
			seen = d; if (step > 0 && step < 5000) last += step;
			return last;
		}
		function adjust(value) { // only for a difference that stays, not for a message that came late
			var difference = value - now();
			if (Math.abs(difference) > 1000 && Math.abs(difference - before) < 300) { last = value; difference = 0; }
			before = difference;
		}
		function state() {
			self.postMessage({ is: 'state', numbers: camera.numbers(), lag: camera.lag(), trouble: camera.trouble, playing: camera.playing, levels: levels }); levels = [];
		}
		function open(m) {
			last = m.clock; seen = new Date().getTime();
			self.window = self; self.performance = { now: now };
			if (m.mark) self.WebKitMediaSource = self.WebKitMediaSource || function () {}; // camera.js asks for it to know what the player needs
			importScripts.apply(null, m.scripts);
			camera = new Camera(m.address, m.gate, {
				setup: function (list, width, height) { self.postMessage({ is: 'setup', list: list, width: width, height: height }); },
				piece: function (kind, data) { // handed over, not copied
					var m = { is: 'piece', kind: kind, data: data };
					if (data.byteLength === data.buffer.byteLength) self.postMessage(m, [data.buffer]); else self.postMessage(m);
				},
				level: function (level, when) { levels.push([level, when]); }
			});
			state(); setInterval(state, 250);
		}
		self.onmessage = function (event) {
			var m = event.data;
			if (m.go === 'open') try { open(m); } catch (e) { self.postMessage({ is: 'failed' }); }
			else if (m.go === 'clock') adjust(m.value);
			else if (!camera) return;
			else if (m.go === 'late') camera.late(m.value);
			else if (m.go === 'gate') camera.setGate(m.value);
			else if (m.go === 'close') { camera.close(); self.close(); }
		};
		return null;
	}
}());
