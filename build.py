# /// script
# requires-python = ">=3.10"
# dependencies = ["markdown==3.10.3"]
# ///

import base64
import hashlib
import re
import shutil
import sys
from datetime import date
from html import escape
from pathlib import Path

import markdown

ROOT = Path(__file__).parent
CONTENT = ROOT / "content"
DRAFTS = ROOT / "drafts"
DIST = ROOT / "dist"
STATIC = ROOT / "static"
INCLUDE_DRAFTS = "--drafts" in sys.argv
ASSETS = ["style.css", "theme.js", "nav.js", "dither.js", "robots.txt"]

SITE_NAME = "Vincent Elster"
SECTIONS = [("work", "Work", "w"), ("text", "Text", "t"), ("food", "Food", "f")]
DATED = {"text", "food"}

THEME_SCRIPT = """
  if (localStorage.getItem('theme') === 'light') {
    document.documentElement.classList.add('light');
  }
"""

DATE_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}-")
PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")
TASK = re.compile(r"<li>(\s*<p>)?\[([ xX])\] ?")

md = markdown.Markdown(extensions=["extra", "sane_lists", "smarty"])


def parse_front_matter(text):
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---\n", 3)
    if end == -1:
        return {}, text
    meta = {}
    for line in text[4:end].splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            meta[key.strip()] = value.strip()
    return meta, text[end + 5 :]


def slugify(value):
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")


def task_list(html):
    def box(m):
        checked = " checked" if m[2] != " " else ""
        return f'<li class="task">{m[1] or ""}<input type="checkbox"{checked}> '

    return TASK.sub(box, html)


def read(path):
    meta, body = parse_front_matter(path.read_text(encoding="utf-8"))
    return meta, task_list(md.reset().convert(body))


def indent(html, spaces=6):
    pad = " " * spaces
    return "\n".join(pad + line if line else line for line in html.splitlines())


def nav_html(current):
    items = []
    for slug, label, key in SECTIONS:
        attrs = f' data-key="{key}"'
        if slug == current:
            attrs += ' aria-current="page"'
        items.append(
            f'        <li><a href="/{slug}/"{attrs}>'
            f"<kbd>{label[0]}</kbd>{label[1:]}</a></li>"
        )
    return "\n".join(items)


def render(template, *, title, description, header, current, main):
    values = {
        "title": escape(title),
        "description": escape(description),
        "theme_script": THEME_SCRIPT,
        "header": header,
        "nav": nav_html(current),
        "main": main,
    }
    return PLACEHOLDER.sub(lambda m: values[m.group(1)], template)


def write(path, html):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(html, encoding="utf-8")


def collect(section):
    folders = [(CONTENT / section, False)]
    if INCLUDE_DRAFTS:
        folders.append((DRAFTS / section, True))

    posts = []
    for folder, unpublished in folders:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.md")):
            if path.name == "index.md":
                continue
            meta, body = read(path)
            flagged = meta.get("draft", "").lower() == "true"
            if flagged and not INCLUDE_DRAFTS:
                continue
            stem = DATE_PREFIX.sub("", path.stem)
            posted = None
            if meta.get("date"):
                posted = date.fromisoformat(meta["date"])
            elif DATE_PREFIX.match(path.stem):
                posted = date.fromisoformat(path.stem[:10])
            posts.append(
                {
                    "slug": slugify(meta.get("slug") or stem),
                    "title": meta.get("title") or stem.replace("-", " ").title(),
                    "description": meta.get("description", ""),
                    "date": posted,
                    "order": int(meta["order"]) if meta.get("order") else 9999,
                    "draft": unpublished or flagged,
                    "body": body,
                }
            )
    if section in DATED:
        posts.sort(key=lambda p: (p["date"] or date.min, p["title"]), reverse=True)
    else:
        posts.sort(key=lambda p: (p["order"], p["title"]))
    return posts


def post_list(section, posts):
    if not posts:
        return "      <p>Nothing here yet.</p>"
    rows = ['      <ul class="posts">']
    for number, post in enumerate(posts, 1):
        label = escape(post["title"]) + (" (draft)" if post["draft"] else "")
        key = f' data-key="{number}"' if number < 10 else ""
        cap = f"<kbd>{number}</kbd>" if number < 10 else ""
        row = f'        <li><a href="/{section}/{post["slug"]}/"{key}>{cap}{label}</a>'
        if post["date"]:
            stamp = post["date"]
            row += f'<time datetime="{stamp.isoformat()}">{stamp.strftime("%d %b %Y")}</time>'
        rows.append(row + "</li>")
    rows.append("      </ul>")
    return "\n".join(rows)


def headers_file():
    digest = hashlib.sha256(THEME_SCRIPT.encode("utf-8")).digest()
    csp = (
        "default-src 'none'; "
        f"script-src 'self' 'sha256-{base64.b64encode(digest).decode()}'; "
        "style-src 'self'; "
        "img-src 'self' data:; "
        "base-uri 'none'; "
        "form-action 'none'; "
        "frame-ancestors 'none'"
    )
    return "\n".join(
        [
            "/*",
            "  X-Content-Type-Options: nosniff",
            "  Referrer-Policy: strict-origin-when-cross-origin",
            f"  Content-Security-Policy: {csp}",
            "",
        ]
    )


def main():
    template = (ROOT / "templates" / "base.html").read_text(encoding="utf-8")

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir()

    meta, body = read(CONTENT / "index.md")
    home_header = (
        f'      <h1 class="name">{escape(SITE_NAME)}</h1>\n'
        f'      <p class="tagline">{meta.get("tagline", "")}</p>'
    )
    write(
        DIST / "index.html",
        render(
            template,
            title=SITE_NAME,
            description=meta.get("description", ""),
            header=home_header,
            current="",
            main=indent(body),
        ),
    )
    pages = 1
    drafted = 0

    site_header = (
        f'      <p class="site"><a href="/" data-key="v">'
        f"<kbd>V</kbd>{escape(SITE_NAME)[1:]}</a></p>"
    )

    missing_meta, missing_body = read(CONTENT / "404.md")
    missing_title = missing_meta.get("title", "Not found")
    write(
        DIST / "404.html",
        render(
            template,
            title=f"{missing_title} — {SITE_NAME}",
            description=missing_meta.get("description", ""),
            header=site_header,
            current="",
            main=f"      <h1>{escape(missing_title)}</h1>\n{indent(missing_body)}",
        ),
    )
    pages += 1

    for section, label, _ in SECTIONS:
        index_meta, index_body = read(CONTENT / section / "index.md")
        posts = collect(section)

        parts = [f"      <h1>{escape(label)}</h1>"]
        if index_body.strip():
            parts.append(indent(index_body))
        parts.append(post_list(section, posts))
        write(
            DIST / section / "index.html",
            render(
                template,
                title=f"{label} — {SITE_NAME}",
                description=index_meta.get("description", ""),
                header=site_header,
                current=section,
                main="\n".join(parts),
            ),
        )
        pages += 1

        for post in posts:
            prefix = "Draft: " if post["draft"] else ""
            drafted += 1 if post["draft"] else 0
            parts = [f'      <h1>{escape(post["title"])}</h1>']
            if post["date"]:
                stamp = post["date"]
                parts.append(
                    f'      <p class="meta"><time datetime="{stamp.isoformat()}">'
                    f'{stamp.strftime("%d %b %Y")}</time></p>'
                )
            parts.append(indent(post["body"]))
            write(
                DIST / section / post["slug"] / "index.html",
                render(
                    template,
                    title=f'{prefix}{post["title"]} — {SITE_NAME}',
                    description=post["description"],
                    header=site_header,
                    current="",
                    main="\n".join(parts),
                ),
            )
            pages += 1

    for asset in ASSETS:
        shutil.copy2(ROOT / asset, DIST / asset)
    if STATIC.is_dir():
        shutil.copytree(STATIC, DIST / "static")
    (DIST / "_headers").write_text(headers_file(), encoding="utf-8")

    summary = f"built {pages} pages into {DIST.relative_to(ROOT)}/"
    if drafted:
        summary += f" — including {drafted} draft(s), do not deploy this output"
    print(summary)


main()
