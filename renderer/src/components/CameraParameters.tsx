import { LibraryMetaList } from "@/components/ui/library/index";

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

/** 多行值压成一行：EXIF 的某些字段（朝向、说明）自带换行，行内展示不留空。 */
function singleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * 拍摄参数：**一行一对 key-value，键在左、值在右，不换行**。
 *
 * 云端照片信息栏与本地素材信息栏共用这一份 —— 设备 / 镜头在最前，随后是曝光参数
 * （等宽数字），最后是其余 EXIF 明细。值超长时省略，悬停看全称。
 */
export function CameraParameters({
  cameraLabel,
  cameraValue,
  lensLabel,
  lensValue,
  parameters,
  details = [],
}: CameraParametersProps) {
  const items = [
    cameraValue ? { key: "camera", label: cameraLabel, value: singleLine(cameraValue) } : null,
    lensValue ? { key: "lens", label: lensLabel, value: singleLine(lensValue) } : null,
    ...parameters.map((parameter) => ({
      key: `param-${parameter.label}`,
      label: parameter.label,
      value: singleLine(parameter.value),
      mono: true,
    })),
    ...details.map((detail) => ({
      key: `detail-${detail.label}`,
      label: detail.label,
      value: singleLine(detail.value),
    })),
  ].filter((item): item is NonNullable<typeof item> => Boolean(item?.value));

  if (items.length === 0) return null;

  return <LibraryMetaList items={items} />;
}
