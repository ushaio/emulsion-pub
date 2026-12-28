export const SOURCE_STORAGE_KEY = "mo-gallery:resource-library-source";

/**
 * 资源库来源：自部署站点云端（cloud）、MO云（mo-cloud）、本地（local）、公众号（wechat）。
 * 两朵云可以同时连接，作为两个独立的云端来源并列出现（见 ResourceLibrary）。
 */
export type LibrarySource = "cloud" | "mo-cloud" | "local" | "wechat";

export type CloudLibrarySource = "cloud" | "mo-cloud";

export function isCloudLibrarySource(source: LibrarySource): source is CloudLibrarySource {
  return source === "cloud" || source === "mo-cloud";
}

/** 云端来源对应的后端云服务：cloud→自部署，mo-cloud→MO云。 */
export function cloudServiceForLibrarySource(source: CloudLibrarySource): "self" | "mo" {
  return source === "mo-cloud" ? "mo" : "self";
}

/** 云服务对应的资源库来源页签。 */
export function librarySourceForCloudService(service: "self" | "mo"): CloudLibrarySource {
  return service === "mo" ? "mo-cloud" : "cloud";
}

/**
 * 「公众号」来源暂时从资源库入口里收起来。
 *
 * 页面与数据层都不删（`WeChatLibrary`、绑定门禁、永久/临时素材都还在原位），只是顶栏的
 * 来源切换暂时不给它位置 —— 那部分还在打磨，摆在切换里容易被读成「可以用了」。
 * 这个值同时管住三条入口：切换里有没有这一项、`?source=wechat` 的旧链接认不认、
 * localStorage 里剩下的 "wechat" 认不认。改回 true 即整体恢复。
 */
export const WECHAT_SOURCE_ENABLED = false;

export function isLibrarySource(value: string | null): value is LibrarySource {
  if (value === "cloud" || value === "mo-cloud" || value === "local") return true;
  return WECHAT_SOURCE_ENABLED && value === "wechat";
}