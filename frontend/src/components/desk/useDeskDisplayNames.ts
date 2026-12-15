import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { deskDisplayName } from "./labels";

export function deskDefinitionRef(preset: string) {
  const id = preset.trim();
  return id.includes("/") ? id : `builtin/${id}`;
}

export function useDeskDisplayNames(ids: readonly string[]) {
  const [names, setNames] = useState<ReadonlyMap<string, string | undefined>>(() => new Map());

  useEffect(() => {
    let active = true;
    function updateName(id: string, name: string | undefined) {
      if (!active) return;
      setNames((current) => current.get(id) === name ? current : new Map(current).set(id, name));
    }

    // Let an in-flight name lookup finish after navigation instead of aborting
    // it, which would surface as a failed request in the browser console.
    for (const id of new Set(ids)) {
      api.desk.definition(id).then((definition) => {
        updateName(id, definition.definition_id === id ? deskDisplayName(definition) : undefined);
      }).catch(() => updateName(id, undefined)); // Older runs can outlive their definitions.
    }
    return () => { active = false; };
  }, [ids]);

  return names;
}

export function useDeskDisplayName(preset: string | undefined) {
  const id = preset ? deskDefinitionRef(preset) : undefined;
  const ids = useMemo(() => id ? [id] : [], [id]);
  return useDeskDisplayNames(ids).get(id ?? "");
}
