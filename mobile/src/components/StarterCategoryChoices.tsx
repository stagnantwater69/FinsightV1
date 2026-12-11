import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api } from "../lib/api";
import { space } from "../theme/tokens";
import { Button, Checkbox, T } from "./ui";

interface StarterCategory {
  key: string;
  name: string;
  description: string;
}

interface Props {
  businessType: string;
  selectedKeys: string[];
  onChange: (keys: string[]) => void;
  disabled?: boolean;
}

export function StarterCategoryChoices(props: Props) {
  const businessType = props.businessType.trim();
  return businessType ? <ChoicesForType key={businessType} {...props} businessType={businessType} /> : null;
}

function ChoicesForType({ businessType, selectedKeys, onChange, disabled }: Props) {
  const request = useRef<AbortController | null>(null);
  const [categories, setCategories] = useState<StarterCategory[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const result = await api.get<{ categories: StarterCategory[] }>("/business-profiles/starter-categories", {
        type: businessType,
      }, controller.signal);
      if (!controller.signal.aborted) setCategories(result.categories);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <View style={{ marginBottom: space.md, gap: space.xs }}>
      {categories === null ? (
        <Button
          title={failed ? "Retry starter categories" : selectedKeys.length > 0 ? "Review starter categories" : "Choose starter categories"}
          variant="ghost"
          onPress={() => void load()}
          disabled={disabled}
          loading={loading}
        />
      ) : categories.length === 0 ? (
        <T variant="caption" accessibilityLiveRegion="polite">There are no starter categories for this business type.</T>
      ) : (
        <>
          <T variant="label" accessibilityRole="header">Starter categories</T>
          <T variant="caption">Choose the categories to add when you create this business.</T>
          {categories.map(({ key, name, description }) => (
            <Checkbox
              key={key}
              label={name}
              hint={description}
              checked={selectedKeys.includes(key)}
              disabled={disabled}
              onChange={(checked) => onChange(checked ? [...selectedKeys, key] : selectedKeys.filter((id) => id !== key))}
              style={{ marginBottom: 0 }}
            />
          ))}
        </>
      )}
      {failed ? (
        <T variant="caption" accessibilityLiveRegion="polite">Couldn't load starter categories. You can add categories after setup.</T>
      ) : null}
    </View>
  );
}
