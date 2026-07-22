import { useCallback, useEffect, useState } from "react";

export function useAsync<T>(loader: () => Promise<T>, dependencies: readonly unknown[], pollMs?: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loader());
      setError(undefined);
    } catch (value) {
      setError(value instanceof Error ? value : new Error("Error desconocido"));
    } finally {
      setLoading(false);
    }
  }, dependencies);
  useEffect(() => {
    void reload();
    if (!pollMs) return undefined;
    const timer = window.setInterval(() => void reload(), pollMs);
    return () => window.clearInterval(timer);
  }, [reload, pollMs]);
  return { data, error, loading, reload, setData };
}
