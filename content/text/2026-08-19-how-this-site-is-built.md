---
title: How This Site Is Built
date: 2026-08-19
description: Markdown in, static HTML out, deployed on push.
---

This page exists to prove the pipeline works, and to show every element the
stylesheet needs to handle. Delete it once you have something real to say.

## The loop

Writing a post means adding one file:

1. Create `content/text/2026-08-20-something.md`.
2. Give it a `title` and a `date`.
3. Push.

Cloudflare Pages does the rest. There is no step four.

## What the build does

It walks `content/`, converts each markdown file, and drops the result into the
same shell every page uses — so the nav, the theme toggle, and the key caps are
defined once rather than copied per page. Section membership comes from the
folder name, which is how the `T` cap knows to look pressed while you are
reading this.

> The nice property of generating a site is that the thing you deploy stays
> a pile of static files. Nothing executes at request time.

Inline `code` looks like this, and a block looks like this:

```
uv run --script build.py
python3 -m http.server 8000 -d dist
```

Two commands: one to build, one to look at it. Neither is needed to publish,
since the build runs on push — they are for checking your work before it is
public.

---

Links [look like this](/food/), and the horizontal rule above separates a
closing note from the body.
