// Package media 是照片资源的主域：照片、相册、上传队列、存储巡检与待注册上传任务。
//
// 依赖方向：media → core / official。上传完成后的官方云注册信息由本包记录，
// 但官方云会话与接口错误仍归 official 包。
package media
