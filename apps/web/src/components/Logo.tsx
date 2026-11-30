import { cn } from "@/lib/utils";

/** Marca do produto: a mesma do favicon. */
export const Logo = ({ className }: { className?: string }) => (
  <img src="/favicon.svg" alt="" className={cn("size-9 rounded-[10px] shadow-[0_0_24px_rgba(255,31,53,0.45)]", className)} />
);
