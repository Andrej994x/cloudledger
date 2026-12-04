"use client";

import { ErrorView } from "@/components/shared/error-view";

export default function DemoError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorView error={error} retry={retry} homeHref="/demo" />;
}
