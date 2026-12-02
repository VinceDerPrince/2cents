# 2cents

Personal site, live at https://2cents.pages.dev. Markdown in `content/` is built
into `dist/` by `build.py` and deployed by Cloudflare Pages on every push to `main`.

## Write a post

```bash
$EDITOR $(make new T="Post Title")              # text (default)
$EDITOR $(make new T="Post Title" S=food)       # food
$EDITOR $(make new T="Post Title" S=work)       # work
$EDITOR $(make new T="Post Title" DRAFT=1)      # into drafts/ instead
```

The new file starts like this:

```markdown
---
title: Post Title
date: 2026-11-14
description: One line for search results and link previews.
---

Body in markdown.
```

Optional fields, one `key: value` per line (no YAML nesting, lists or quotes):

| Field | Effect |
| --- | --- |
| `slug: my-url` | Changes the URL to `/text/my-url/` |
| `order: 1` | Sort position in `work` (lower comes first) |
| `draft: true` | Hides a committed file from the live site |

## Preview

```bash
make serve      # http://localhost:8000
make drafts     # same, including drafts/ (never deploy this output)
```

## Publish

```bash
git add content/
git commit -m "post: title"
git push
```

Cloudflare rebuilds the site within a minute or two, and emails you if the build fails.

Publishing a draft: `mv drafts/text/foo.md content/text/foo.md`, then commit.

## Where things are

| Edit this | To change |
| --- | --- |
| `content/index.md` | Home page (`tagline:` is the line under the name) |
| `content/<section>/index.md` | Intro text above a section's post list |
| `content/<section>/*.md` | Posts → `/<section>/<slug>/` |
| `content/404.md` | Not-found page |
| `templates/base.html` | Page layout, shared by every page |
| `style.css` | Styling |
| `static/` | Images and files, served at `/static/...` |

Never edit `dist/`, because every build deletes and recreates it.

## Gotchas

- **`drafts/` is not in git.** It exists only on this laptop, so back it up.
- **Internal links** start and end with a slash: `[link](/text/foo/)`, not `foo.html`.
- **Images:** put them in `static/` and link them as `![alt](/static/pic.jpg)`.
- **Keyboard shortcuts:** `w` `t` `f` `v` switch sections, and `1`–`9` open posts on a section page.

## Other commands

```bash
make clean      # delete dist/
make lock       # after changing the dependencies at the top of build.py
```

`CLAUDE.md` covers how the build works and the roadmap.
