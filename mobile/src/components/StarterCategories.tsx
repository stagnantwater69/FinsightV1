import { useEffect, useState } from "react";
import { View } from "react-native";
import { api } from "../lib/api";
import { space } from "../theme/tokens";
import { Button, Checkbox, Disclosure, T } from "./ui";

interface StarterCategory {
  key: string;
  name: string;
  description: string;
}

interface Props {
  type: string;
  selected: string[];
  onChange: (keys: string[]) => void;
  disabled: boolean;
}

export function StarterCategories({ type, ...props }: Props) {
  const [options, setOptions] = useState<StarterCategory[] | null>(null);
  if (!type.trim()) return null;
  return (
    <Disclosure
      title="Starter categories"
      summary={props.selected.length ? `${props.selected.length} selected` : "Optional expense categories for this business"}
    >
      <StarterOptions {...props} type={type.trim()} options={options} onLoad={setOptions} />
    </Disclosure>
  );
}

function StarterOptions({ type, selected, onChange, disabled, options, onLoad }: Props & {
  options: StarterCategory[] | null;
  onLoad: (options: StarterCategory[]) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (options) return;
    const request = new AbortController();
    api.get<{ categories: StarterCategory[] }>("/business-profiles/starter-categories", { type }, request.signal)
      .then(({ categories }) => {
        if (!request.signal.aborted) onLoad(categories);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [type, options, onLoad, attempt]);

  if (!options && !failed) return <T variant="caption" accessibilityLiveRegion="polite">Loading categories...</T>;

  return (
    <View style={{ gap: space.xs }}>
      {failed ? (
        <>
          <T variant="caption" accessibilityLiveRegion="polite">Couldn't load categories. You can still create your business.</T>
          <Button title="Try again" variant="ghost" disabled={disabled} onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} />
        </>
      ) : (
        <T variant="caption">Select the expense categories to add when you create your business.</T>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {options?.length ? (
          <Button title="Select all" variant="ghost" disabled={disabled || selected.length === options.length}
            onPress={() => onChange(options.map((category) => category.key))} />
        ) : null}
        {selected.length ? <Button title="Clear selection" variant="ghost" disabled={disabled} onPress={() => onChange([])} /> : null}
      </View>
      {options?.map(({ key, name, description }) => (
        <Checkbox
          key={key}
          label={name}
          hint={description}
          checked={selected.includes(key)}
          onChange={(checked) => onChange(checked ? [...selected, key] : selected.filter((value) => value !== key))}
          disabled={disabled}
          style={{ marginBottom: 0 }}
        />
      ))}
    </View>
  );
}
