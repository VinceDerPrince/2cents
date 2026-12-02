PORT ?= 8000
S ?= text
BUILD := uv run --locked --script build.py
DEST = $(if $(DRAFT),drafts,content)/$(S)

.PHONY: build serve drafts dev new clean lock

build:
	$(BUILD)

new:
	@test -n "$(T)" || { echo 'usage: make new T="Post Title" [S=text|food|work] [DRAFT=1]' >&2; exit 1; }
	@slug=$$(printf '%s' "$(T)" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | sed 's/^-*//; s/-*$$//'); \
	if [ "$(S)" = work ]; then \
		file="$(DEST)/$$slug.md"; fields="order: 1\nwhen:\ndescription:"; \
	else \
		today=$$(date +%F); \
		file="$(DEST)/$$today-$$slug.md"; fields="date: $$today\ndescription:"; \
	fi; \
	if [ -e "$$file" ]; then echo "exists: $$file" >&2; exit 1; fi; \
	mkdir -p "$(DEST)"; \
	printf -- "---\ntitle: %s\n$$fields\n---\n\n" "$(T)" > "$$file"; \
	echo "$$file"

dev:
	python3 dev.py $(PORT) --drafts

serve: build
	python3 -m http.server $(PORT) -d dist

drafts:
	$(BUILD) --drafts
	python3 -m http.server $(PORT) -d dist

clean:
	rm -rf dist

lock:
	uv lock --script build.py
