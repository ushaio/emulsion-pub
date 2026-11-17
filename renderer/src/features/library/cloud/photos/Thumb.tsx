import { useState } from "react";

// 缩略图：加载完成前保持透明，避免滚动时图片"闪现"；
// ref 回调兜底缓存命中场景（complete 已为 true 时 onLoad 不会再触发）
//
// 刻意不加 loading="lazy"：卡片所在的行已经由虚拟化窗口管理，只有接近视口才挂进 DOM。
// 在窗口之上再叠一层懒加载，浏览器会把「已挂载但尚未进入视口的行」的解码往后推，
// 等到用户甩动、行真的进入视口时才开始解码 → 那几行先白后亮，就是"不跟手"的手感。
// 本地资源库的网格早已按这个结论去掉 lazy（见 CHANGELOG 的甩动露白修复）。
export function Thumb({
  src,
  alt,
  className,
  width,
  height,
}: {
  src: string;
  alt: string;
  className: string;
  width?: number;
  height?: number;
}) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      src={src}
      alt={alt}
      width={width || undefined}
      height={height || undefined}
      decoding="async"
      draggable={false}
      ref={(el) => {
        if (el?.complete && el.naturalWidth > 0) setLoaded(true);
      }}
      onLoad={() => setLoaded(true)}
      className={`${className} ${loaded ? "opacity-100" : "opacity-0"}`}
    />
  );
}
