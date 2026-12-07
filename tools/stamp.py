#!/usr/bin/env python3
"""Stamps index.html's own scripts and stylesheet with a mark of their contents.

Run before every publish:  python3 tools/stamp.py

A browser keeps a script for ten minutes without asking for it again, even
when the page around it is reloaded. Without the mark, a page published a
moment ago runs with the script from before, and stops where the two no
longer agree (7 Dec 2026: the new page with the old app.js showed no
products and no order). With the mark, a changed file has a new address,
so the page and its scripts always arrive together.

tests/packer.test.js fails if a mark is out of date.
"""
import hashlib
import pathlib
import re

root = pathlib.Path(__file__).resolve().parent.parent
path = root / "index.html"
page = path.read_text()


def mark(match):
    name = match.group(2)
    digest = hashlib.sha1((root / name).read_bytes()).hexdigest()[:10]
    return f'{match.group(1)}{name}?v={digest}"'


stamped = re.sub(r'((?:src|href)=")((?:js/[\w.-]+\.js|styles\.css))(?:\?v=\w+)?"', mark, page)
if stamped != page:
    path.write_text(stamped)
    print("index.html stamped")
else:
    print("index.html already up to date")
