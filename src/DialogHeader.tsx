import type { ReactElement, ReactNode } from "react";
import { type IconName, Icon } from "./icons";

/** What a dialog is about, as the original app draws it: an icon, the title, and under it what it does. */
export function DialogHeader({ name, icon, tone, title, children }: {
  /** The title is `<name>-title`, what is under it `<name>-body`. */
  name: string;
  /** Or what takes its place. */
  icon: IconName | ReactElement;
  /** For what is lost, or needs care. */
  tone?: "danger" | "warning";
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="dialog-header" data-tone={tone}>
      {typeof icon === "string" ? <Icon name={icon} size={20} /> : icon}
      <div>
        <h2 id={`${name}-title`}>{title}</h2>
        {children && <div id={`${name}-body`}>{children}</div>}
      </div>
    </div>
  );
}
