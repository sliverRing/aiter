# Run the generated startup files in an actual interactive zsh with isolated history.
set -e
zmodload zsh/zpty
zmodload zsh/zselect

wait_for_output() {
  local expected=$1 received='' chunk
  local -i deadline=$(( SECONDS + 5 ))
  while (( SECONDS < deadline )); do
    if zpty -r terminal chunk; then
      received+=$chunk
      [[ $received == *"$expected"* ]] && return 0
    else
      zselect -t 2 || true
    fi
  done
  print -ru2 -- "Expected ${(V)expected} in terminal output, received ${(V)received}"
  return 1
}

profile=$AITER_ORIG_ZDOTDIR
print -rl -- 'echo $((31 + 11))' 'pwd' > "$profile/.zsh_history"
cat > "$profile/.zshrc" <<'ZSH'
: ${HISTFILE:=$ZDOTDIR/.zsh_history}
HISTSIZE=100
SAVEHIST=100
PROMPT='ready> '
ZSH

zpty -b terminal /bin/zsh "$@"
trap 'zpty -d terminal 2>/dev/null || true' EXIT
wait_for_output 'ready> '
zpty -wn terminal $'\e[A'
wait_for_output 'pwd'
zpty -wn terminal $'\e[A'
wait_for_output '31 + 11'
zpty -wn terminal $'\e[B'
wait_for_output 'pwd'
zpty -wn terminal $'\x15e'
wait_for_output 'cho $((31 + 11))'
zpty -wn terminal $'\e[C\r'
wait_for_output $'42\r\n'
zpty -wn terminal $'false\r'
wait_for_output $'\e]133;D;1\a'
zpty -d terminal

command_probe='(( ! ${+functions[_zsh_autosuggest_start]} )) && print command-mode-ok'
zpty -b terminal /bin/zsh "$@" -c "${(q)command_probe}"
wait_for_output 'command-mode-ok'
zpty -d terminal

# A user's own plugin and history settings take precedence over the bundled copy.
cat >> "$profile/.zshrc" <<'ZSH'
HISTFILE="$HOME/custom history"
_zsh_autosuggest_start() { print -r -- user-plugin; }
precmd() {
  if [[ $HISTFILE == "$HOME/custom history" && $(_zsh_autosuggest_start) == user-plugin ]]; then
    PROMPT='user-config-ok> '
  fi
}
ZSH
zpty -b terminal /bin/zsh "$@"
wait_for_output 'user-config-ok> '
zpty -d terminal

# Login profiles can relocate the remaining startup files before zsh reads .zshrc.
mkdir "$HOME/relocated profile"
print -r -- 'export ZDOTDIR="$HOME/relocated profile"' > "$profile/.zprofile"
cat > "$HOME/relocated profile/.zshrc" <<'ZSH'
precmd() {
  if (( ${+functions[_zsh_autosuggest_start]} )); then PROMPT='relocated-ok> '; fi
}
ZSH
zpty -b terminal /bin/zsh "$@"
wait_for_output 'relocated-ok> '
