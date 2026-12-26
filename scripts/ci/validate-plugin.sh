#!/usr/bin/env bash
set -euo pipefail

# Validate sui-dev-agents plugin structure
# Usage: ./scripts/ci/validate-plugin.sh

PLUGIN_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ERRORS=0

echo "=== Validating sui-dev-agents plugin ==="

# 1. Validate plugin.json is valid JSON
echo -n "Checking plugin.json... "
if python3 -m json.tool "$PLUGIN_ROOT/.claude-plugin/plugin.json" >/dev/null 2>&1; then
  echo "OK"
else
  echo "FAIL: Invalid JSON"
  ERRORS=$((ERRORS + 1))
fi

# 2. Validate hooks.json is valid JSON
echo -n "Checking hooks.json... "
if python3 -m json.tool "$PLUGIN_ROOT/hooks/hooks.json" >/dev/null 2>&1; then
  echo "OK"
else
  echo "FAIL: Invalid JSON"
  ERRORS=$((ERRORS + 1))
fi

# 3. Validate all agent files referenced in plugin.json exist
echo -n "Checking agent file references... "
MISSING_AGENTS=0
while IFS= read -r agent_path; do
  agent_path=$(echo "$agent_path" | tr -d '", ')
  if [[ -n "$agent_path" && "$agent_path" == ./* ]]; then
    if [[ ! -f "$PLUGIN_ROOT/.claude-plugin/$agent_path" && ! -f "$PLUGIN_ROOT/$agent_path" ]]; then
      # Try relative to plugin.json location
      resolved="$PLUGIN_ROOT/.claude-plugin/$agent_path"
      if [[ ! -f "$resolved" ]]; then
        resolved="$PLUGIN_ROOT/${agent_path#./}"
        if [[ ! -f "$resolved" ]]; then
          echo ""
          echo "  MISSING: $agent_path"
          MISSING_AGENTS=$((MISSING_AGENTS + 1))
        fi
      fi
    fi
  fi
done < <(python3 -c "
import json, sys
with open('$PLUGIN_ROOT/.claude-plugin/plugin.json') as f:
    data = json.load(f)
for a in data.get('agents', []):
    print(a)
" 2>/dev/null)
if [[ $MISSING_AGENTS -eq 0 ]]; then
  echo "OK"
else
  ERRORS=$((ERRORS + MISSING_AGENTS))
fi

# 4. Validate agent .md files have frontmatter
echo -n "Checking agent frontmatter... "
MISSING_FM=0
for md in "$PLUGIN_ROOT"/agents/*.md; do
  if ! head -1 "$md" | grep -q '^---$'; then
    echo ""
    echo "  MISSING frontmatter: $(basename "$md")"
    MISSING_FM=$((MISSING_FM + 1))
  fi
done
if [[ $MISSING_FM -eq 0 ]]; then
  echo "OK"
else
  ERRORS=$((ERRORS + MISSING_FM))
fi

# 5. Validate all skills have SKILL.md
echo -n "Checking skill definitions... "
MISSING_SKILLS=0
for skill_dir in "$PLUGIN_ROOT"/skills/*/; do
  [[ -d "$skill_dir" ]] || continue
  if [[ ! -f "$skill_dir/SKILL.md" ]]; then
    echo ""
    echo "  MISSING SKILL.md: $(basename "$skill_dir")"
    MISSING_SKILLS=$((MISSING_SKILLS + 1))
  fi
done
if [[ $MISSING_SKILLS -eq 0 ]]; then
  echo "OK"
else
  ERRORS=$((ERRORS + MISSING_SKILLS))
fi

# 5b. Frontmatter must be YAML that a strict parser accepts, with the fields a host needs.
# Claude Code repairs some invalid frontmatter by itself; `npx skills`, skill-validator and
# other hosts do not, so a skill that loads here can be unreadable there.
echo -n "Checking frontmatter is strict YAML... "
if ! command -v ruby >/dev/null 2>&1; then
  echo "FAIL: ruby not found (this check uses its YAML parser)"
  ERRORS=$((ERRORS + 1))
elif FM_OUT=$(PLUGIN_ROOT="$PLUGIN_ROOT" ruby -ryaml -rdate -e '
  bad = 0
  ARGV.each do |path|
    rel = path.sub(ENV["PLUGIN_ROOT"] + "/", "")
    need = path.include?("/commands/") ? %w[description] : %w[name description]
    m = File.read(path, encoding: "UTF-8").match(/\A---\r?\n(.*?)\r?\n---\s*$/m)
    if m.nil?
      bad += 1
      puts "#{rel}: no frontmatter block"
      next
    end
    begin
      fm = YAML.safe_load(m[1], permitted_classes: [Date, Time])
    rescue StandardError => e
      bad += 1
      puts "#{rel}: #{e.message.sub(/\A\(<unknown>\): /, "")}"
      next
    end
    unless fm.is_a?(Hash)
      bad += 1
      puts "#{rel}: frontmatter is not a mapping"
      next
    end
    need.each do |key|
      next if fm[key].is_a?(String) && !fm[key].strip.empty?
      bad += 1
      puts "#{rel}: `#{key}` is missing or is not a string"
    end
    # A skill is invoked by its directory name; a different `name` makes two names for one skill.
    if path.end_with?("/SKILL.md") && fm["name"].is_a?(String)
      dir = File.basename(File.dirname(path))
      if fm["name"] != dir
        bad += 1
        puts "#{rel}: `name` is #{fm["name"]} but the directory is #{dir}"
      end
    end
  end
  puts "#{ARGV.size} files" if bad.zero?
  exit(bad.zero? ? 0 : 1)
' "$PLUGIN_ROOT"/skills/*/SKILL.md "$PLUGIN_ROOT"/agents/*.md "$PLUGIN_ROOT"/commands/*.md 2>&1); then
  echo "OK ($FM_OUT)"
else
  echo "FAIL"
  echo "$FM_OUT" | sed 's/^/  /'
  ERRORS=$((ERRORS + 1))
fi

# 6. Version consistency: plugin.json == marketplace.json == README banner == CHANGELOG latest
echo -n "Checking version consistency... "
# `|| true` on every substitution: under set -e a missing banner would otherwise
# kill the script before the FAIL diagnostic prints
PLUGIN_V=$(python3 -c "import json;print(json.load(open('$PLUGIN_ROOT/.claude-plugin/plugin.json'))['version'])" 2>/dev/null || true)
MARKET_V=$(python3 -c "import json;print(json.load(open('$PLUGIN_ROOT/.claude-plugin/marketplace.json'))['plugins'][0]['version'])" 2>/dev/null || true)
README_V=$(grep -m1 -oE '\*\*v[0-9]+\.[0-9]+\.[0-9]+\*\*' "$PLUGIN_ROOT/README.md" | tr -d '*v' || true)
CHANGELOG_V=$(grep -m1 -oE '^## \[[0-9]+\.[0-9]+\.[0-9]+\]' "$PLUGIN_ROOT/CHANGELOG.md" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)
LANDING_BAD=$(grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' "$PLUGIN_ROOT/landing/index.html" | sort -u | grep -v "^v$PLUGIN_V\$" || true)
if [[ -n "$PLUGIN_V" && "$PLUGIN_V" == "$MARKET_V" && "$PLUGIN_V" == "$README_V" && "$PLUGIN_V" == "$CHANGELOG_V" && -z "$LANDING_BAD" ]]; then
  echo "OK ($PLUGIN_V)"
else
  echo "FAIL: plugin.json=$PLUGIN_V marketplace.json=$MARKET_V README=$README_V CHANGELOG=$CHANGELOG_V landing-stray=${LANDING_BAD:-none}"
  ERRORS=$((ERRORS + 1))
fi

# 7. Validate hook scripts are executable
echo -n "Checking hook scripts... "
NON_EXEC=0
for script in "$PLUGIN_ROOT"/scripts/hooks/*.sh; do
  [[ -f "$script" ]] || continue
  if [[ ! -x "$script" ]]; then
    echo ""
    echo "  NOT executable: $(basename "$script")"
    NON_EXEC=$((NON_EXEC + 1))
  fi
done
if [[ $NON_EXEC -eq 0 ]]; then
  echo "OK"
else
  ERRORS=$((ERRORS + NON_EXEC))
fi

echo ""
if [[ $ERRORS -eq 0 ]]; then
  echo "All checks passed!"
  exit 0
else
  echo "FAILED: $ERRORS error(s) found"
  exit 1
fi
