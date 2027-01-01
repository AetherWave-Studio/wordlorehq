"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * A page saved to a home screen is often resumed rather than reloaded, which
 * would leave yesterday's word up. Ask the server again when the day is over.
 */
export function RefreshAtMidnight({ day }: { day: number }) {
  const router = useRouter();

  useEffect(() => {
    const denverDay = (when: Date) => when.toLocaleDateString("en-CA", { timeZone: "America/Denver" });
    const shown = new Date(day * 86_400_000).toLocaleDateString("en-CA", { timeZone: "UTC" });
    const check = () => {
      if (document.visibilityState === "visible" && denverDay(new Date()) !== shown) router.refresh();
    };
    const timer = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [day, router]);

  return null;
}
