// Package core 是服务层的地基：HTTP 代理客户端、日志、设置、桌面更新与总览。
//
// 不依赖任何其它 services 子包，只被它们依赖。各业务包共用的小工具
// （HTTPClient / ClipText / FirstNonEmpty / ReadFile / StableFeedID 等）也从这里取，
// 不要为了一个字符串函数去反向依赖业务包。
package core
