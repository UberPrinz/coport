import { Capabilities, quote, tags } from './boardProtocol'

export const STAGE1 = [
    ' (R=$?;S=$(stty -g 2>/dev/null);[ -n "$S" ]||exit 9;trap \'stty "$S" 2>/dev/null\' 0;',
    'stty -echo||exit 9;t="-t 10";(echo x|read -t 1 x) 2>/dev/null||{ t=;stty -icanon min 0 time 100||exit 9; };',
    'echo CoPoRt-FB1;L=;while IFS= read $t -r X;do if [ "$X" = CoPoRt-FB2 ];then eval "$L";exit $R;fi;L="$L $X";done;exit $R)',
].join('')

const script = [
    'stty raw opost -echo -isig -ixon -ixoff -icrnl -iexten min 0 time 100 || exit 9;',
    'exec 2>/dev/null; export LC_ALL=C; N=NONCE; T=@$N@;',
    'o(){ printf \'\\033]6974;%s;%s\\007\' "$N" "$*"; };',
    'has(){ case ",$disabled," in *,"$1",*) return 1;; esac; command -v "$1" >/dev/null; };',
    'missing=; for x in stat ls gzip base64 uuencode hexdump od head dd md5sum sha1sum sha256sum cksum; do has "$x" || missing="$missing,$x"; done;',
    'list=-; down=-; up=-; ch=-; fh=-;',
    'if has stat && stat -c %f / >/dev/null; then list=stat; elif has ls; then',
    'if ls -ldn --time-style=+%s / >/dev/null; then list=ls-gnu; elif ls -ldne / >/dev/null; then list=ls-bb; else list=ls; fi; fi;',
    'if has base64; then down=b64; has gzip && down=gzip+b64;',
    'elif has uuencode && uuencode -m - </dev/null >/dev/null; then down=uu;',
    'elif has hexdump; then down=hex; elif has od; then down=od; fi;',
    'if has head && head -c 1 /dev/null >/dev/null; then up=head; elif has dd && dd if=/dev/null iflag=fullblock count=0 2>/dev/null; then up=dd-fullblock; elif has base64; then up=base64; fi;',
    'for x in cksum sha256sum sha1sum md5sum; do has "$x" && ch=$x; done;',
    'for x in cksum sha1sum md5sum sha256sum; do has "$x" && fh=$x; done;',
    'alg(){ case "$1" in cksum) echo cksum;; *) echo "${1%sum}";; esac; };',
    'hash(){ "$1" | cut -d\' \' -f1; };',
    'prefix(){ sed "s/^/${T}L /"; };',
    'NL=$(printf "\\nx"); NL=${NL%x}; CR=$(printf "\\r"); safe(){ case "$1" in *"$NL"*|*"$CR"*) return 1;; esac; };',
    'lsop(){ flags=$1; shift; case "$list" in ls-gnu) ls "$flags" --time-style=+%s "$@";; ls-bb) ls "${flags}e" "$@";; *) ls "$flags" "$@";; esac; };',
    'batch(){ if [ "$list" = stat ]; then stat -c "${T}L %f %s %Y %n" "$@"; else lsop -ldn "$@" | prefix; fi; };',
    'validtarget(){ [ ! -L "$1" ] && { [ ! -e "$1" ] || [ -f "$1" ]; }; };',
    'listing()( cd "$1" && [ -r . ] && [ -x . ] || return 13; set --; skipped=0;',
    'for x in ./* ./.[!.]* ./..?*; do [ -e "$x" ] || [ -L "$x" ] || continue; safe "$x" || { skipped=$((skipped+1)); continue; };',
    'if [ "$list" != stat ] && [ -L "$x" ]; then',
    'record=$(lsop -ldn "$x" && printf .) || continue; record=${record%"$NL."}; safe "$record" || { skipped=$((skipped+1)); continue; };',
    '[ "$#" -eq 0 ] || batch "$@" || return 1; set --; printf "%sL %s\\n" "$T" "$record"; continue; fi;',
    'set -- "$@" "$x"; if [ "$#" -eq 64 ]; then batch "$@" || return 1; set --; fi; done;',
    '[ "$#" -eq 0 ] || batch "$@" || return 1; o E "$q" 0 "$skipped"; );',
    'encode(){ case "$1" in gzip+b64) gzip -1c | base64;; b64) base64;; uu) uuencode -m - | sed \'1d;/^====$/d\';; hex) hexdump -v -e \'1/1 "%02x"\'; echo;; od) od -An -v -tx1 | tr -d \' \\n\'; echo;; esac | fold -w76 | sed "/^$/d;s/^/$T:/"; };',
    'sourceblock(){ dd if="$a" bs="$d" skip="$i" count=1 2>/dev/null; };',
    'block(){ if [ -n "$scratch" ]; then cat "$scratch"; else sourceblock; fi; };',
    'readcmd(){ if [ "$timed" = y ]; then IFS= read -t 10 -r cmd; else IFS= read -r cmd; fi; };',
    'timed=n; if (echo x | (read -t 1 x)); then timed=y; fi;',
    'tmp=; scratch=; cleanup(){ [ -z "$scratch" ] || rm -f "$scratch"; [ -z "$tmp" ] || rm -f "$tmp" "$tmp.c" "$tmp.d"; }; trap \'cleanup; stty "$S" 2>/dev/null\' 0;',
    'o R "$list" "$down" "$up" "$(alg "$ch")" "$(alg "$fh")" "$missing";',
    'while readcmd; do case "$cmd" in "$N Q") break;; "$N "*) ;; *) break;; esac;',
    'eval "set -- $cmd"; shift; q=$1; fn=$2; a=$3; b=$4; c=$5; d=$6; e=$7; rc=0; result=;',
    'case "$fn" in k) continue;;',
    'l) listing "$a" && continue; rc=$?;;',
    's) if ! safe "$a"; then rc=22; elif [ ! -e "$a" ]; then rc=2; else (base=${a##*/}; dir=${a%/*}; cd "${dir:-/}" || exit 13; x=./${base:-.};',
    'if [ "$list" = stat ]; then stat -Lc "${T}L %f %s %Y %n" "$x"; else lsop -Lldn "$x" | prefix; fi) || rc=$?; fi;;',
    'readlink|realpath) if [ "$fn" = realpath ] && ! command -v realpath >/dev/null; then p=$(readlink -f "$a"); else p=$("$fn" "$a"); fi && printf \'%s\\n\' "$p" | fold -bw240 | prefix || rc=2;;',
    'mkdir) if [ -e "$a" ] || [ -L "$a" ]; then rc=17; else mkdir "$a" || rc=13; fi;;',
    'rmdir) if [ ! -d "$a" ]; then rc=2; else rmdir "$a" || rc=39; fi;;',
    'unlink) if [ -L "$a" ]; then rm "$a" || rc=13; elif [ -d "$a" ]; then rc=21; elif [ -e "$a" ]; then rm "$a" || rc=13; else rc=2; fi;;',
    'g) if [ ! -f "$a" ]; then o E "$q" 22; continue; fi; if [ ! -r "$a" ]; then o E "$q" 13; continue; fi; i=$b; end=$((b+c)); while [ "$i" -lt "$end" ]; do',
    'if [ "$8" = pseudo ]; then scratch=$(mktemp) && sourceblock > "$scratch" || { rc=1; break; }; fi;',
    'o C "$q" "$i"; block | encode "$e"; n=$(block | wc -c); n=$((n+0)); o D "$q" "$i" "$n" "$(block | hash "$ch")"; i=$((i+1)); if [ -n "$scratch" ]; then rm -f "$scratch"; scratch=; fi; done;;',
    'f) if [ ! -f "$a" ]; then rc=22; elif [ ! -r "$a" ]; then rc=13; elif [ "$b" = 0 ]; then',
    'if [ "$(dd if="$a" bs=1 count=1 | wc -c)" -gt 0 ]; then rc=75; else result=$(hash "$fh" < /dev/null); fi;',
    'elif [ "$(wc -c < "$a")" -ne "$b" ]; then rc=75; else result=$(hash "$fh" < "$a") || rc=1; fi;;',
    'p) target="$b"; validtarget "$target" || { o E "$q" 22; continue; };',
    '[ -z "$tmp" ] || { o E "$q" 16; continue; }; dir=${a%/*}; pattern=????????-????-????-????-????????????;',
    'for old in "${dir:-/}"/.coport-upload-$pattern.tmp; do [ -f "$old" ] || continue; rm -f "$old" "$old.c" "$old.d"; done;',
    'tmp=$a; (set -C; : > "$tmp") || { tmp=; rc=13; };;',
    'w) [ "$a" = "$tmp" ] && [ -n "$tmp" ] || break; case "$up" in head) head -c "$b" > "$tmp.c";;',
    'dd-fullblock) dd iflag=fullblock bs="$b" count=1 of="$tmp.c";; base64) IFS= read -r payload && printf %s "$payload" | base64 -d > "$tmp.c";; esac;',
    'if [ "$(wc -c < "$tmp.c")" -eq "$b" ] && [ "$(hash "$ch" < "$tmp.c")" = "$c" ]; then cat "$tmp.c" >> "$tmp" || rc=1; else rc=74; fi; rm -f "$tmp.c";;',
    'h) result=$(hash "$fh" < "$a") || rc=1;;',
    'v) [ "$a" = "$tmp" ] && [ -n "$tmp" ] && [ "$b" = "$target" ] || break; validtarget "$b" || { cleanup; tmp=; o E "$q" 22; continue; };',
    'if [ -e "$b" ]; then if [ "$list" = stat ]; then mode=$(stat -Lc %a "$b"); else perm=$(ls -Lld "$b" | cut -c2-10);',
    'mode=$(printf \'%s\' "$perm" | awk \'{m=0;for(i=1;i<=9;i++)m=2*m+(substr($0,i,1)~/[rwxts]/);s=4*($0~/^..[sS]/)+2*($0~/^.....[sS]/)+($0~/[tT]$/);printf "%d%03o",s,m}\'); fi;',
    'chmod "$mode" "$tmp" || rc=13; fi;',
    'if [ "$rc" = 0 ]; then mv -f "$tmp" "$b" && tmp= || rc=1; fi;;',
    'z) cleanup; tmp=;; *) rc=64;; esac; o E "$q" "$rc" "$result"; done;',
    'cleanup; tmp=; stty "$S"; o Z; exit $R',
].join('\n')

export function stage2 (nonce: string, disabled = process.env.COPORT_SERIAL_FS_DISABLE_TOOLS ?? '', cached?: Capabilities): string {
    tags(nonce)
    const tools = disabled.split(/[,\s]+/).filter(x => /^[a-z0-9]+$/.test(x))
    const setting = 'disabled=' + quote(tools.join(',')) + ',"${COPORT_SERIAL_FS_DISABLE_TOOLS:-}";'
    if (setting.length >= 256) { throw new Error('Tool mask exceeds loader line limit') }
    let body = script.replace('NONCE', nonce)
    if (cached) {
        const { list, down, up, chunkHash, fileHash, missing } = cached
        const command = (hash: string) => hash === 'cksum' ? hash : hash + 'sum'
        const selected = 'list=' + quote(list) + '; down=' + quote(down) + '; up=' + quote(up) +
            '; ch=' + quote(command(chunkHash)) + '; fh=' + quote(command(fileHash)) + '; missing=' + quote(missing.join(',')) + ';'
        body = body.slice(0, body.indexOf('missing=;')) + selected + '\n' + body.slice(body.indexOf('alg(){'))
    }
    return setting + '\n' + body + '\nCoPoRt-FB2\n'
}
