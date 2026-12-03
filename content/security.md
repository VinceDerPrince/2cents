---
title: Security Policy
description: How to report a security issue on vincentelster.com.
---

This is a personal, static website. There are no user accounts, no forms and no stored personal data. Still, if you find a security issue, I'd like to hear about it.

## Reporting

Email [security@vincentelster.com](mailto:security@vincentelster.com) with:

- what you found and where (URL, request, header)
- steps to reproduce
- the impact you think it has

Please report findings privately and give me reasonable time to fix them before disclosing publicly (90 days by default, shorter once it's fixed).

## Scope

**In scope:** vincentelster.com and www.vincentelster.com

**Out of scope:**

- Reports from automated scanners without a demonstrated, concrete impact
- Missing "best practice" headers, DNS records or TLS settings without a working attack (several are deliberate trade-offs, e.g. TLS 1.2 support for older devices)
- Clickjacking on pages without sensitive actions
- Denial of service, spam and social engineering
- Infrastructure run by third parties (Cloudflare, GitHub, my registrar); please report those to the vendor directly

## What to expect

This is a one-person side project, so responses are best effort. I aim to reply within 7 days.

There is **no bug bounty** and no payment for reports. I'm happy to credit you on this page if you want.

I won't take legal action against good-faith research that stays within this policy, avoids privacy violations and service disruption, and gives me time to fix the issue.
