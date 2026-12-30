// Moves the camera with Thingino's own web command. It needs nothing but the camera's address: the same host and token, on the web page's port. ES5 only.
// A move is sent at once or not at all: nothing waits in a queue, so the camera never moves later than the key was pressed.
var Motor = (function () {
	var ACROSS = 300, UP_DOWN = 200; // steps for one press. The motor has 3700 for the full turn and 1000 up and down, and makes about 900 a second
	var EVERY_MS = 350;   // a move is finished before the next one is sent
	var REST_MS = 900;    // this long after the last move the camera stands still, and its position can be compared
	function url(address, query) { // null if the address has no token
		var host = /^http:\/\/([^\/:?#]+)/i.exec(address || ''), token = /[?&]token=([^&#]*)/.exec(address || '');
		return host && token ? 'http://' + host[1] + Motor.port + '/x/json-motor.cgi?' + query + '&token=' + token[1] : null;
	}
	// on: ends({ left, right, up, down }) which ways are at their end, failed(text)
	function Motor(address, on) { this.address = address; this.on = on; this.busy = false; this.sentAt = -1e9; this.at = null; this.ends = {}; this.closed = false; this.way = null; this.mixed = false; this.timer = null; this.read(); }
	var P = Motor.prototype;
	P.ask = function (query, done) {
		var me = this, x = new XMLHttpRequest(), target = url(this.address, query), timer;
		if (!target) return done(0, '');
		timer = setTimeout(function () { x.abort(); }, 4000);
		x.onreadystatechange = function () { if (x.readyState !== 4) return; clearTimeout(timer); x.onreadystatechange = null; if (!me.closed) done(x.status, x.responseText); };
		x.open('GET', target, true); x.send(null);
	};
	P.read = function () { // where is it? If it did not get further than before, this way ends here
		var me = this, way = this.way;
		this.ask('d=j', function (status, text) {
			var now, before = me.at;
			try { now = JSON.parse(text).message; now = { x: Number(now.xpos), y: Number(now.ypos) }; } catch (e) { return; }
			if (isNaN(now.x) || isNaN(now.y)) return;
			if (me.busy || Camera.clock() - me.sentAt < REST_MS) return; // moving again already
			me.ends = {};
			if (way && !me.mixed && before && now.x === before.x && now.y === before.y) me.ends[way] = true;
			me.at = now; me.way = null; me.mixed = false; me.on.ends(me.ends);
		});
	};
	P.move = function (way) { // 'left', 'right', 'up' or 'down'. Returns whether it was sent
		var me = this, time = Camera.clock(), x = way === 'left' ? -ACROSS : way === 'right' ? ACROSS : 0, y = way === 'down' ? -UP_DOWN : way === 'up' ? UP_DOWN : 0;
		if (this.closed || this.busy || time - this.sentAt < EVERY_MS) return false;
		this.busy = true; this.sentAt = time; if (this.way && this.way !== way) this.mixed = true; this.way = way; // mixed: there and back is no end
		clearTimeout(this.timer);
		this.ask('d=g&x=' + x + '&y=' + y, function (status) {
			me.busy = false;
			if (status !== 200) me.on.failed(status === 401 || status === 403 ? 'The camera refused to move: check the token' : status === 404 ? 'This camera cannot be moved' : 'The camera did not answer');
			else me.timer = setTimeout(function () { me.read(); }, REST_MS);
		});
		return true;
	};
	P.close = function () { this.closed = true; clearTimeout(this.timer); };
	Motor.port = '';
	return Motor;
}());
