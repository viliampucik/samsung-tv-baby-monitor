"""Offers Baby Monitor to a Samsung TV on your network. Usage: python3 install.py [this computer's IP address]
Then start the user app sync on the TV, as README.md says. Needs only Python 3.8 or newer, and port 80.
On a TV with root SSH, this updates the installed app without a sync: python3 install.py --ssh root@TV"""
import hashlib, http.server, io, pathlib, socket, subprocess, sys, tarfile, zipfile
HERE = pathlib.Path(__file__).resolve().parent

def package():
    data = {f.name: f.read_bytes() for f in sorted((HERE / 'app').iterdir()) if not f.name.startswith('.')}
    for name in [n for n in data if n.endswith('.js')]:   # the TV remembers scripts by name, even after an update: every version gets new names
        new = f'{name[:-3]}-{hashlib.md5(data[name]).hexdigest()[:8]}.js'
        data['index.html'] = data['index.html'].replace(f'src="{name}"'.encode(), f'src="{new}"'.encode()); data[new] = data.pop(name)
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, body in data.items(): archive.writestr(name, body)
        for icon in sorted((HERE / 'icon').glob('*.png')): archive.write(icon, 'icon/' + icon.name)
    return out.getvalue()

def files(address):
    app = package()
    listing = f'''<?xml version="1.0" encoding="UTF-8"?>
<rsp stat="ok">
<list>
<widget id="BabyMonitor">
<title>Baby Monitor</title>
<compression size="{len(app)}" type="zip"/>
<description>Baby Monitor</description>
<download>http://{address}/Widget/BabyMonitor.zip</download>
</widget>
</list>
</rsp>
'''
    return {'/widgetlist.xml': ('text/xml', listing.encode()), '/Widget/BabyMonitor.zip': ('application/zip', app)}

def own_address():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(('192.0.2.1', 9))   # sends nothing: it only picks the network card
        return s.getsockname()[0]

# Runs on the TV. The new files go to a folder of their own first, and index.html moves last, because it names the others.
UPDATE = '''export PATH=/sbin:/bin:/usr/sbin:/usr/bin
cd /mtd_down/widgets/user/BabyMonitor 2>/dev/null && [ -f index.html ] || { echo "Baby Monitor is not installed. Use the sync for the first installation."; exit 1; }
rm -rf new && mkdir new && tar xf - -C new && chown -R app:app new || { rm -rf new; echo "Copying failed. The installed app was not changed."; exit 1; }
old=$(for f in *.js; do [ -e "new/$f" ] || echo "$f"; done)
mv -f new/icon/* icon/ && mv -f new/*.js new/config.xml new/widget.info . && mv -f new/index.html . && rm -f $old && rm -r new && sync && echo "Updated. Unplug the TV for a minute: it keeps opened apps in memory."'''

def update(target):
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(package())) as app, tarfile.open(fileobj=out, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        folder = tarfile.TarInfo('icon'); folder.type = tarfile.DIRTYPE; folder.mode = 0o755; archive.addfile(folder)
        for name in app.namelist(): entry = tarfile.TarInfo(name); entry.size = len(app.read(name)); archive.addfile(entry, io.BytesIO(app.read(name)))
    return subprocess.run(['ssh', '-T', target, UPDATE], input=out.getvalue()).returncode

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        kind, body = FILES.get(self.path.split('?')[0], (None, b''))
        if not kind: return self.send_error(404)
        self.send_response(200); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body))); self.end_headers()
        self.wfile.write(body)

def open_server(address, port=80):
    try: return http.server.ThreadingHTTPServer(('', port), Handler)
    except PermissionError: raise
    except OSError: return http.server.ThreadingHTTPServer((address, port), Handler)   # another program may use the port only for this computer itself

if __name__ == '__main__':
    if sys.argv[1:2] == ['--ssh'] and len(sys.argv) == 3 and not sys.argv[2].startswith('-'): sys.exit(update(sys.argv[2]))
    if len(sys.argv) > 2 or sys.argv[1:2] and sys.argv[1].startswith('-'): sys.exit(__doc__)
    address = sys.argv[1] if len(sys.argv) > 1 else own_address()
    FILES = files(address)
    try: server = open_server(address)
    except PermissionError: sys.exit('Port 80 needs more rights. Try: sudo python3 install.py')
    except OSError as e: sys.exit(f'Port 80 on {address} cannot be used: {e.strerror}. Is another web server running, or is the address wrong?')
    print(f'Server IP for the TV: {address}\nStart the user app sync on the TV. Stop this with Ctrl+C when the app is installed.', flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: print()
