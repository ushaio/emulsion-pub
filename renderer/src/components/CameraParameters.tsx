import { Camera } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CameraParameter {
  label: string;
  value: string;
}

interface CameraParametersProps {
  cameraLabel: string;
  cameraValue?: string | null;
  lensLabel: string;
  lensValue?: string | null;
  parameters: CameraParameter[];
  details?: CameraParameter[];
}

export function CameraParameters({
  cameraLabel,
  cameraValue,
  lensLabel,
  lensValue,
  parameters,
  details = [],
}: CameraParametersProps) {
  const hasEquipment = Boolean(cameraValue || lensValue);

  return (
    <div className="space-y-2.5">
      {hasEquipment && (
        <div
          className="rounded-lg border border-border/40 bg-secondary/25 p-2.5"
        >
          {cameraValue && (
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary/80 text-muted-foreground/90"
              >
                <Camera size={13} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                  {cameraLabel}
                </p>
                <p className="mt-0.5 break-words text-[11px] font-semibold leading-snug text-foreground">
                  {cameraValue}
                </p>
              </div>
            </div>
          )}
          {lensValue && (
            <div
              className={cn(
                "min-w-0",
                cameraValue && "mt-2 border-t border-border/40 pt-2 pl-[2.125rem]",
              )}
            >
              <p className="truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                {lensLabel}
              </p>
              <p className="mt-0.5 break-words text-[11px] leading-snug text-foreground/90">
                {lensValue}
              </p>
            </div>
          )}
        </div>
      )}

      {parameters.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {parameters.map((parameter) => (
            <div
              key={`${parameter.label}-${parameter.value}`}
              className="min-w-0 rounded-md border border-border/40 bg-secondary/35 px-2.5 py-1.5 transition-colors hover:bg-secondary/50"
            >
              <p className="truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                {parameter.label}
              </p>
              <p
                className="mt-0.5 truncate font-mono text-[11px] font-semibold tracking-tight tabular-nums text-foreground"
                title={parameter.value}
              >
                {parameter.value}
              </p>
            </div>
          ))}
        </div>
      )}
      {details.length > 0 && (
        <dl className="space-y-2 rounded-lg border border-border/40 bg-secondary/25 p-2.5">
          {details.map((detail) => (
            <div key={detail.label} className="min-w-0">
              <dt className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                {detail.label}
              </dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-snug [overflow-wrap:anywhere] text-foreground">
                {detail.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
