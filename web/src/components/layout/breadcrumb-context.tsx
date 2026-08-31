import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

interface BreadcrumbContextValue {
  tail: string | null;
  setTail: (label: string | null) => void;
}

const BreadcrumbContext = createContext<BreadcrumbContextValue | null>(null);

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [tail, setTail] = useState<string | null>(null);
  return <BreadcrumbContext.Provider value={{ tail, setTail }}>{children}</BreadcrumbContext.Provider>;
}

export function useBreadcrumbTail() {
  return useContext(BreadcrumbContext)?.tail ?? null;
}

/**
 * 详情页用这个把末段面包屑换成可读名称（例如把租户 ID 换成显示名）。
 * 卸载时自动清空，不会残留到下一个页面。
 */
export function useSetBreadcrumbTail(label: string | null | undefined) {
  const context = useContext(BreadcrumbContext);
  const setTail = context?.setTail;
  useEffect(() => {
    if (!setTail) return;
    setTail(label ?? null);
    return () => setTail(null);
  }, [label, setTail]);
}
