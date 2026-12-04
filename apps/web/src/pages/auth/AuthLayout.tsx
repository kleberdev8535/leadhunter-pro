import type { ReactNode } from "react";
import { motion } from "motion/react";
import { Crosshair, KanbanSquare, MessageSquareText, Moon, Sun, Workflow } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { Logo } from "@/components/Logo";

const features = [
  { icon: Workflow, title: "Automações no WhatsApp", text: "Atenda cada cliente na hora, do primeiro contato à venda." },
  { icon: KanbanSquare, title: "CRM visual", text: "Acompanhe cada oportunidade do primeiro contato ao fechamento." },
  { icon: MessageSquareText, title: "Abordagem responsável", text: "Mensagens no WhatsApp com limites e opt-out." },
];

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle: ReactNode; children: ReactNode }) {
  const { theme, toggle } = useTheme();
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden overflow-hidden bg-[#000000] p-12 text-white lg:flex lg:flex-col">
        <motion.div
          aria-hidden
          className="absolute inset-x-0 top-0 h-[3px] bg-[linear-gradient(90deg,transparent,#ff1f35,transparent)] shadow-[0_0_18px_#ff1f35]"
          animate={{ x: ["-60%", "60%", "-60%"] }}
          transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }}
        />
        <Crosshair aria-hidden strokeWidth={0.08} className="absolute -right-40 -top-24 size-[560px] text-[#ff1f35]" />
        <div
          aria-hidden
          className="absolute inset-0 opacity-[0.07] [background-image:linear-gradient(white_1px,transparent_1px),linear-gradient(90deg,white_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]"
        />
        <div className="relative flex items-center gap-2.5">
          <Logo />
          <span className="font-semibold">LeadHunter Pro</span>
        </div>
        <div className="relative mt-auto max-w-md">
          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            className="text-4xl font-semibold leading-[1.1] tracking-tight"
          >
            Prospecção comercial{" "}
            <span className="bg-gradient-to-r from-[#ff5c68] to-[#ff1f35] bg-clip-text text-transparent">organizada</span>, do
            mapa ao contrato.
          </motion.h2>
          <ul className="mt-10 space-y-5">
            {features.map((f, i) => (
              <motion.li
                key={f.title}
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.25 + i * 0.12, duration: 0.5 }}
                className="flex gap-4"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-[#ff1f35]/60 bg-black">
                  <f.icon className="size-4.5 text-[#ff4d5a]" />
                </div>
                <div>
                  <p className="text-sm font-medium">{f.title}</p>
                  <p className="mt-0.5 text-sm text-slate-400">{f.text}</p>
                </div>
              </motion.li>
            ))}
          </ul>
        </div>
      </div>

      <div className="relative flex items-center justify-center border-l border-border px-5 py-12 sm:px-10">
        <button type="button" onClick={toggle} aria-label={theme === "dark" ? "Usar tema claro" : "Usar tema escuro"} className="absolute right-5 top-5 rounded-lg border p-2 text-muted transition-colors hover:border-primary hover:text-primary">
          {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="w-full max-w-sm"
        >
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo />
            <span className="font-semibold">LeadHunter Pro</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1.5 text-sm text-muted">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </motion.div>
      </div>
    </div>
  );
}
