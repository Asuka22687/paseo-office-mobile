import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Text, type TextInput as NativeTextInput, type TextInputProps, View } from "react-native";
import { useRpc } from "../../../host/client";
import type { PluginTheme } from "../../../host/contract";
import { TextInput, useToast } from "../../../host/ui";
import { blockOf, TextButton, type } from "../../../kit/design/look";
import { centeredRow, IconButton } from "../../../kit/design/ui";
import { withRetry } from "../../../kit/rpc-retry";
import { excelFindRpc, type SheetInfo } from "../shared";
import type { Edits } from "./edits";
import { colOfKey, keyOf, rowOfKey, shownInput } from "./model";
import type { Selection } from "./selection";
import type { Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

type Match = [sheet: number, row: number, column: number];
const byPlace = (a: Match, b: Match) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Looks for a text in all sheets, and goes from one match to the next. `forget` hears that nobody waits for the last one any more, and `replaceAll` puts another text in its place on all of the `sheet` that shows. */
export function useFind({ book, bySheet, sheetIndex, mountedRef, showSheet }: Sheets, sheet: SheetInfo, { version, count, inputAt, setCells }: Edits, selectionRef: RefObject<Selection>,
  { theme, compact, field, showError, forget, leave, replaceAll }: { theme: PluginTheme; compact: boolean; field: TextInputProps; showError(error: unknown): void; forget(): void; leave(): void; replaceAll(find: string, text: string): void }) {
  const findCells = useRpc(excelFindRpc), toast = useToast(), inputRef = useRef<NativeTextInput>(null);
  /** The text for the place of the one that is found, and null where it is only looked for. */
  const [other, setOther] = useState<string | null>(null);
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [finding, setFinding] = useState(false);
  const [found, setFound] = useState<{ query: string; forward: boolean; matches: Match[]; truncated: boolean } | null>(null);
  /** The match gone to last. Corrected, it may be none any more. */
  const [at, setAt] = useState<Match | null>(null);
  const request = useRef(0);
  function cancelFind() {
    request.current++;
    setFinding(false);
    setFound(null);
    forget();
  }

  // Unsaved edits are not in the file, so their matches are worked out here.
  const matches = useMemo(() => {
    if (!found) return [];
    if (!count) return found.matches;
    const needle = found.query.toLowerCase();
    const result = found.matches.filter(([index, r, c]) => {
      const edit = bySheet.get(index)?.pending.get(keyOf(r, c));
      return edit === undefined || shownInput(edit).toLowerCase().includes(needle);
    });
    const have = new Set(result.map(([index, r, c]) => `${index}:${keyOf(r, c)}`));
    for (const [index, { pending }] of bySheet) {
      for (const [key, value] of pending) {
        if (value && shownInput(value).toLowerCase().includes(needle) && !have.has(`${index}:${key}`)) result.push([index, rowOfKey(key), colOfKey(key)]);
      }
    }
    result.sort(byPlace);
    return result;
  }, [found, version, count]);

  /** How many matches come before a cell. */
  const placeOf = (cell: Match) => matches.filter((each) => byPlace(each, cell) < 0).length;
  /** Goes to the match at a place or the one behind it, or else to the one before it. */
  const goToMatch = (from: Match, forward: boolean) => {
    // What is typed must not go into a cell that nobody sees. Of a sheet that was not looked at yet it is not known.
    const hidden = ([index, r, c]: Match) => { const info = index === sheetIndex ? sheet : bySheet.get(index)?.info; return !!info && (info.rowHeights[r] === 0 || info.colWidths[c] === 0); };
    let place = placeOf(from) - (forward ? 0 : 1), left = matches.length;
    const after = (at: number) => matches[(at + matches.length) % matches.length];
    while (left > 0 && hidden(after(place))) { place += forward ? 1 : -1; left--; }
    if (!left) { if (matches.length) toast.show(t("All matches are in hidden rows or columns")); return; }
    const next = after(place);
    setAt(next);
    const [target, r, c] = next;
    void showSheet(target, { r, c });
  };

  const runFind = async (forward = true) => {
    const text = query.trim();
    if (!text) return;
    if (found && found.query === text) {
      const { r, c } = selectionRef.current.active, [index, row, column] = at ?? [sheetIndex, r, c];
      goToMatch([index, row, column + (at && forward ? 1 : 0)], forward);
      return;
    }
    if (finding) return;
    const own = ++request.current;
    setFinding(true);
    try {
      const result = await withRetry(() => findCells({ path: book.path, mtime: book.mtime, query: text }), {
        attempts: 2, shouldContinue: () => mountedRef.current && own === request.current,
      });
      if (!mountedRef.current || own !== request.current) return;
      setFound({ query: text, forward, ...result });
      setAt(null);
    } catch (error) {
      if (mountedRef.current && own === request.current) showError(error);
    } finally {
      if (own === request.current) setFinding(false);
    }
  };

  // After a new search, jump to the first match at or after the selection, or to the last one before it.
  const firstJumpFor = useRef<unknown>(null);
  useEffect(() => {
    if (!found || firstJumpFor.current === found) return;
    firstJumpFor.current = found;
    if (matches.length === 0) {
      toast.show(t("Couldn't find '{0}'", found.query));
      return;
    }
    const { r, c } = selectionRef.current.active;
    goToMatch([sheetIndex, r, c], found.forward);
  }, [found, matches]);

  /** Puts the other text into the match gone to last, and goes to the next. One that nobody looks at any more, or that is hidden, stays as it is. */
  const replaceOne = () => {
    const { r, c } = selectionRef.current.active;
    if (query.trim() && at && other !== null && byPlace(at, [sheetIndex, r, c]) === 0) {
      const input = inputAt(r, c), next = input.replace(new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), () => other);
      if (next !== input) setCells([[r, c, next]]); else toast.show(t("Text isn't in the entered value, so nothing changed"));
    }
    void runFind();
  };

  const openFind = (replace = false) => {
    setOther(replace ? other ?? "" : null);
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const closeFind = () => {
    setOpen(false);
    cancelFind();
    leave();
  };

  const place = useMemo(() => at ? placeOf(at) : 0, [matches, at]);
  const marks = useMemo(() => {
    if (!open || matches.length === 0) return null;
    const map = new Map<number, boolean>();
    for (const each of matches) if (each[0] === sheetIndex) map.set(keyOf(each[1], each[2]), !!at && byPlace(each, at) === 0);
    return map;
  }, [open, matches, at, sheetIndex]);

  const { edge } = blockOf(compact), sized = { theme, compact };
  const view = open ? (<>
    <View style={{ ...centeredRow, gap: compact ? 0 : 4, paddingLeft: edge, paddingRight: compact ? 4 : edge, paddingBottom: compact ? 4 : 3 }}>
      <TextInput
        ref={inputRef}
        value={query}
        selectTextOnFocus
        onChangeText={(text) => {
          setQuery(text);
          if (query.trim() !== text.trim()) cancelFind();
        }}
        onSubmitEditing={() => void runFind(true)}
        onKeyPress={(event) => {
          if (event.nativeEvent.key === "Escape") closeFind();
        }}
        blurOnSubmit={false}
        returnKeyType="search"
        placeholder={t("Find (value or formula)")}
        {...field}
      />
      {finding ? (
        <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
      ) : (
        <Text style={{ fontSize: type(theme, compact).small, color: theme.colors.foregroundMuted, minWidth: 44, textAlign: "center" }}>
          {found ? `${Math.min(place + 1, matches.length)}/${matches.length}${found.truncated ? "+" : ""}` : ""}
        </Text>
      )}
      <IconButton {...sized} icon="ArrowUp" label={t("Previous match")} disabled={!query.trim()} onPress={() => void runFind(false)} />
      <IconButton {...sized} icon="ArrowDown" label={t("Next match")} disabled={!query.trim()} onPress={() => void runFind(true)} />
      <IconButton {...sized} icon="X" label={t("Close find")} onPress={closeFind} />
    </View>
    {other !== null && <View style={{ ...centeredRow, gap: compact ? 0 : 4, paddingLeft: edge, paddingRight: compact ? 4 : edge, paddingBottom: compact ? 4 : 3 }}>
      <TextInput value={other} onChangeText={setOther} onSubmitEditing={replaceOne} onKeyPress={event => { if (event.nativeEvent.key === "Escape") closeFind(); }} blurOnSubmit={false} placeholder={t("Replace with")} accessibilityLabel={t("Replace with")} {...field} />
      <TextButton {...sized} label={t("Replace")} disabled={!query.trim()} onPress={replaceOne} />
      <TextButton {...sized} label={t("All")} name={t("Replace all on this sheet")} disabled={!query.trim()} onPress={() => replaceAll(query.trim(), other)} />
    </View>}
  </>) : null;
  return { open, openFind, closeFind, runFind, cancelFind, marks, view };
}
