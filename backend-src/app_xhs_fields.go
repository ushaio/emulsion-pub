package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// 小红书发布资料（话题 / 地点 / 合集 / 活动）：在已经打开的图文编辑页上，
// 按页面自己的交互逐项应用。
//
// 为什么不直接拼接口请求：这些设置项的值最终由创作页的编辑器状态决定（话题是
// ProseMirror 里的 topic 节点、地点/合集/活动是设置面板里的选中态），只调接口
// 写不进当前页面，发布时仍会丢。这里让页面自己完成联想、校验和落状态。
//
// 失败不猜：找不到控件就返回一条具体的 warning，由调用方写进结果，让用户
// 在窗口里补；不把「点了但没生效」当成成功。

const (
	xhsApplyTopicTimeout      = 12 * time.Second
	xhsApplyLocationTimeout   = 12 * time.Second
	xhsApplyCollectionTimeout = 15 * time.Second
	xhsApplyActivityTimeout   = 15 * time.Second
	xhsApplyPollInterval      = 300 * time.Millisecond
)

// xhsApplyPublicationFields 应用发布资料，返回没能应用的项。
func xhsApplyPublicationFields(ctx context.Context, conn PlatformConn, input xhsDraftInput) []string {
	var warnings []string

	if input.Activity != nil {
		if err := xhsApplyActivity(ctx, conn, *input.Activity); err != nil {
			warnings = append(warnings, "活动「"+input.Activity.ActivityName+"」未应用："+err.Error())
		}
	}
	if input.Location != nil {
		if err := xhsApplyLocation(ctx, conn, *input.Location); err != nil {
			warnings = append(warnings, "地点「"+input.Location.Name+"」未应用："+err.Error())
		}
	}
	if input.Collection != nil {
		if err := xhsApplyCollection(ctx, conn, *input.Collection); err != nil {
			warnings = append(warnings, "合集「"+input.Collection.Name+"」未应用："+err.Error())
		}
	}
	for _, topic := range input.Topics {
		if strings.TrimSpace(topic.Name) == "" {
			continue
		}
		if inserted, err := xhsInsertTopic(ctx, conn, topic.Name); err != nil {
			warnings = append(warnings, "话题「"+topic.Name+"」未应用："+err.Error())
		} else if !inserted {
			warnings = append(warnings, "话题「"+topic.Name+"」未应用：页面没有写入话题")
		}
	}
	return warnings
}

// ─── 话题 ──────────────────────────────────────────────────────────────────

// xhsClickTopicSuggestionExpr 在话题联想浮层里点中同名话题；没有联想结果时，
// 只在页面提供了「创建新话题」项的情况下点它。
const xhsClickTopicSuggestionExpr = `(function(name){
  var box=document.getElementById('creator-editor-topic-container');
  if(!box) return '';
  var items=[].slice.call(box.querySelectorAll('.item')).filter(function(e){return e.offsetParent!==null;});
  var exact=null, create=null;
  for(var i=0;i<items.length;i++){
    var nameEl=items[i].querySelector('.name');
    var text=((nameEl?nameEl.textContent:items[i].textContent)||'').trim();
    var plain=text.charAt(0)==='#'?text.slice(1):text;
    if(plain===name || text==='#'+name){ exact=items[i]; break; }
    if(items[i].querySelector('.num.newTopic')) create=items[i];
  }
  var target=exact||create;
  if(!target) return '';
  target.click();
  return '1';
})(%s)`

// xhsTopicAnchorExpr 判断正文里是否已经有同名话题（活动也会自动带话题）。
const xhsTopicAnchorExpr = `(function(name){
  var nodes=document.querySelectorAll('a[data-topic],.tiptap-topic');
  for(var i=0;i<nodes.length;i++){
    var raw=nodes[i].getAttribute('data-topic')||'';
    try{var o=JSON.parse(raw); if(o&&o.name===name) return '1';}catch(e){}
    if((nodes[i].textContent||'').indexOf('#'+name)>=0) return '1';
  }
  return '';
})(%s)`

// xhsInsertTopic 在正文末尾输入 #话题 并点中联想项，把纯文本变成真正的话题节点。
func xhsInsertTopic(ctx context.Context, conn PlatformConn, name string) (bool, error) {
	name = strings.TrimSpace(strings.TrimPrefix(name, "#"))
	if name == "" {
		return false, nil
	}
	if value, err := xhsEvalString(ctx, conn, fmt.Sprintf(xhsTopicAnchorExpr, xhsJSString(name))); err == nil && strings.TrimSpace(value) == "1" {
		return true, nil
	}
	if value, err := xhsEvalString(ctx, conn, xhsFocusBodyEndExpr); err != nil {
		return false, fmt.Errorf("定位正文编辑区失败：%w", err)
	} else if value != "1" {
		return false, errors.New("没找到正文编辑区")
	}
	if _, err := conn.call(ctx, "Input.insertText", map[string]any{"text": "\n#" + name}); err != nil {
		return false, fmt.Errorf("输入话题失败：%w", err)
	}
	clickExpr := fmt.Sprintf(xhsClickTopicSuggestionExpr, xhsJSString(name))
	if value, err := xhsPollEval(ctx, conn, clickExpr, xhsApplyTopicTimeout); err != nil || strings.TrimSpace(value) != "1" {
		if err != nil {
			return false, err
		}
		return false, errors.New("没有等到话题联想结果")
	}
	// 页面写入 topic 节点是异步的；轮询确认，避免「点了但没进正文」。
	if value, err := xhsPollEval(ctx, conn, fmt.Sprintf(xhsTopicAnchorExpr, xhsJSString(name)), 5*time.Second); err == nil && strings.TrimSpace(value) == "1" {
		return true, nil
	}
	return false, errors.New("已点击联想项，但正文里没有出现话题")
}

// ─── 地点 ──────────────────────────────────────────────────────────────────

// xhsFocusLocationInputExpr 清空并聚焦「添加地点」的搜索框。
const xhsFocusLocationInputExpr = `(function(){
  var inputs=[].slice.call(document.querySelectorAll('.address-card-select input,input[placeholder="添加地点"]')).filter(function(e){return e.offsetParent!==null;});
  var el=inputs[0];
  if(!el) return '';
  el.click();
  el.focus();
  var setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  if(setter){ setter.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); }
  return '1';
})()`

const xhsClickLocationOptionExpr = `(function(name){
  var items=[].slice.call(document.querySelectorAll('.option-item')).filter(function(e){return e.offsetParent!==null;});
  for(var i=0;i<items.length;i++){
    var n=items[i].querySelector('.option-name');
    var text=((n?n.textContent:items[i].textContent)||'').trim();
    if(text===name || text.indexOf(name)>=0){ items[i].click(); return '1'; }
  }
  return '';
})(%s)`

const xhsLocationSelectedExpr = `(function(name){
  var roots=[].slice.call(document.querySelectorAll('.address-card-select')).filter(function(e){return e.offsetParent!==null;});
  for(var i=0;i<roots.length;i++){ if((roots[i].textContent||'').indexOf(name)>=0) return '1'; }
  var inputs=document.querySelectorAll('.address-card-select input');
  for(var j=0;j<inputs.length;j++){ if((inputs[j].value||'').indexOf(name)>=0) return '1'; }
  return '';
})(%s)`

// xhsApplyLocation 在「添加地点」里搜索并选中一个地点。
func xhsApplyLocation(ctx context.Context, conn PlatformConn, loc xhsLocationRef) error {
	name := strings.TrimSpace(loc.Name)
	if name == "" {
		return nil
	}
	if value, err := xhsEvalString(ctx, conn, fmt.Sprintf(xhsLocationSelectedExpr, xhsJSString(name))); err == nil && strings.TrimSpace(value) == "1" {
		return nil
	}
	if value, err := xhsEvalString(ctx, conn, xhsFocusLocationInputExpr); err != nil {
		return fmt.Errorf("定位地点搜索框失败：%w", err)
	} else if value != "1" {
		return errors.New("没找到「添加地点」入口")
	}
	if _, err := conn.call(ctx, "Input.insertText", map[string]any{"text": name}); err != nil {
		return fmt.Errorf("输入地点失败：%w", err)
	}
	clickExpr := fmt.Sprintf(xhsClickLocationOptionExpr, xhsJSString(name))
	if value, err := xhsPollEval(ctx, conn, clickExpr, xhsApplyLocationTimeout); err != nil || strings.TrimSpace(value) != "1" {
		if err != nil {
			return err
		}
		return errors.New("没有等到地点搜索结果")
	}
	if value, err := xhsPollEval(ctx, conn, fmt.Sprintf(xhsLocationSelectedExpr, xhsJSString(name)), 5*time.Second); err == nil && strings.TrimSpace(value) == "1" {
		return nil
	}
	return errors.New("已点击地点，但设置项没有更新")
}

// ─── 合集 ──────────────────────────────────────────────────────────────────

const xhsOpenCollectionExpr = `(function(){
  var el=document.querySelector('.collection-plugin-wrapper');
  if(!el || el.offsetParent===null) return '';
  el.click();
  return '1';
})()`

const xhsClickCollectionItemExpr = `(function(name){
  var root=document.querySelector('.collection-plugin-popover-content');
  if(!root) return '';
  var items=[].slice.call(root.querySelectorAll('.item')).filter(function(e){return e.offsetParent!==null;});
  for(var i=0;i<items.length;i++){
    if((items[i].textContent||'').indexOf(name)>=0){ items[i].click(); return '1'; }
  }
  return 'no-item';
})(%s)`

const xhsClickCreateCollectionExpr = `(function(){
  var root=document.querySelector('.collection-plugin-popover-content');
  if(!root) return '';
  var footers=[].slice.call(root.querySelectorAll('.popover-footer'));
  for(var i=0;i<footers.length;i++){
    if((footers[i].textContent||'').indexOf('创建合集')>=0){ footers[i].click(); return '1'; }
  }
  return '';
})()`

const xhsCollectionSelectedExpr = `(function(name){
  var el=document.querySelector('.collection-plugin-wrapper');
  if(el && (el.textContent||'').indexOf(name)>=0) return '1';
  var items=[].slice.call(document.querySelectorAll('.collection-plugin-popover-content .item'));
  for(var i=0;i<items.length;i++){
    if((items[i].textContent||'').indexOf(name)>=0 && items[i].classList.contains('selected')) return '1';
  }
  return '';
})(%s)`

// xhsApplyCollection 选中已有合集；ID 为空且按名称找不到时，用页面的「创建合集」弹窗新建。
func xhsApplyCollection(ctx context.Context, conn PlatformConn, col xhsCollectionRef) error {
	name := strings.TrimSpace(col.Name)
	if name == "" {
		return nil
	}
	if value, err := xhsEvalString(ctx, conn, fmt.Sprintf(xhsCollectionSelectedExpr, xhsJSString(name))); err == nil && strings.TrimSpace(value) == "1" {
		return nil
	}
	if value, err := xhsEvalString(ctx, conn, xhsOpenCollectionExpr); err != nil {
		return fmt.Errorf("打开合集设置失败：%w", err)
	} else if value != "1" {
		return errors.New("没找到「加入合集」入口")
	}
	clickExpr := fmt.Sprintf(xhsClickCollectionItemExpr, xhsJSString(name))
	value, err := xhsPollEval(ctx, conn, clickExpr, xhsApplyCollectionTimeout)
	if err == nil && strings.TrimSpace(value) == "1" {
		if selected, _ := xhsPollEval(ctx, conn, fmt.Sprintf(xhsCollectionSelectedExpr, xhsJSString(name)), 5*time.Second); strings.TrimSpace(selected) == "1" {
			return nil
		}
		return errors.New("已点击合集，但设置项没有更新")
	}
	if strings.TrimSpace(col.ID) != "" {
		if err != nil {
			return err
		}
		return errors.New("当前账号的合集列表里没有这一项")
	}
	// 列表里没有同名合集：用页面自己的创建弹窗新建，创建成功后会自动选中。
	if err := xhsCreateCollection(ctx, conn, name, strings.TrimSpace(col.Desc)); err != nil {
		return err
	}
	if selected, _ := xhsPollEval(ctx, conn, fmt.Sprintf(xhsCollectionSelectedExpr, xhsJSString(name)), 15*time.Second); strings.TrimSpace(selected) == "1" {
		return nil
	}
	return errors.New("已提交新建合集，但没有确认它被选中")
}

const xhsFocusCollectionNameExpr = `(function(){
  var el=document.querySelector('.create-collection-input input,input.create-collection-input,input[placeholder="好的合集名称能吸引更多用户"]');
  if(!el || el.offsetParent===null) return '';
  el.focus(); el.select();
  return '1';
})()`

const xhsFocusCollectionDescExpr = `(function(){
  var el=document.querySelector('.create-collection-textarea textarea,textarea.create-collection-textarea,textarea[placeholder="简单介绍你的合集"]');
  if(!el || el.offsetParent===null) return '';
  el.focus(); el.select();
  return '1';
})()`

const xhsClickCreateCollectionButtonExpr = `(function(){
  var btns=[].slice.call(document.querySelectorAll('.create-btn')).filter(function(e){return e.offsetParent!==null;});
  if(!btns.length) return '';
  btns[0].click();
  return '1';
})()`

// xhsCreateCollection 在创作页的「创建合集」弹窗里填名称/简介并提交。
func xhsCreateCollection(ctx context.Context, conn PlatformConn, name, desc string) error {
	if value, err := xhsEvalString(ctx, conn, fmt.Sprintf(xhsClickCreateCollectionExpr)); err != nil {
		return fmt.Errorf("打开新建合集失败：%w", err)
	} else if value != "1" {
		return errors.New("合集浮层里没有「创建合集」入口")
	}
	if value, err := xhsPollEval(ctx, conn, xhsFocusCollectionNameExpr, 8*time.Second); err != nil || strings.TrimSpace(value) != "1" {
		if err != nil {
			return err
		}
		return errors.New("新建合集弹窗没有出现")
	}
	if _, err := conn.call(ctx, "Input.insertText", map[string]any{"text": name}); err != nil {
		return fmt.Errorf("填写合集名称失败：%w", err)
	}
	if desc != "" {
		if value, err := xhsEvalString(ctx, conn, xhsFocusCollectionDescExpr); err == nil && strings.TrimSpace(value) == "1" {
			_, _ = conn.call(ctx, "Input.insertText", map[string]any{"text": desc})
		}
	}
	if value, err := xhsEvalString(ctx, conn, xhsClickCreateCollectionButtonExpr); err != nil {
		return fmt.Errorf("提交新建合集失败：%w", err)
	} else if value != "1" {
		return errors.New("新建合集弹窗里没有提交按钮")
	}
	return nil
}

// ─── 活动 ──────────────────────────────────────────────────────────────────

const xhsClickActivityExpr = `(function(name){
  var cards=[].slice.call(document.querySelectorAll('.activity-card')).filter(function(e){return e.offsetParent!==null;});
  for(var i=0;i<cards.length;i++){
    var n=cards[i].querySelector('.activity-name');
    var text=((n?n.textContent:cards[i].textContent)||'').trim();
    if(text.indexOf(name)<0) continue;
    var btn=cards[i].querySelector('.action');
    if(btn && (btn.textContent||'').indexOf('取消关联')>=0) return '1';
    if(btn){ btn.click(); return '1'; }
  }
  return '';
})(%s)`

const xhsActivitySelectedExpr = `(function(name){
  var cards=[].slice.call(document.querySelectorAll('.activity-card')).filter(function(e){return e.offsetParent!==null;});
  for(var i=0;i<cards.length;i++){
    var n=cards[i].querySelector('.activity-name');
    var text=((n?n.textContent:cards[i].textContent)||'').trim();
    if(text.indexOf(name)<0) continue;
    var btn=cards[i].querySelector('.action');
    if(cards[i].classList.contains('selected') || (btn && (btn.textContent||'').indexOf('取消关联')>=0)) return '1';
  }
  return '';
})(%s)`

// xhsApplyActivity 关联官方活动。
//
// 创作页只在活动卡片区展示前 2 个活动的「关联活动」入口；「更多」抽屉里只有
// 「添加话题」，不能建立活动关联。所以这里只认卡片区里能找到的活动，找不到就
// 明确说明，不去点「更多」假装关联成功。
func xhsApplyActivity(ctx context.Context, conn PlatformConn, act xhsActivityRef) error {
	name := strings.TrimSpace(act.ActivityName)
	if name == "" {
		return nil
	}
	if value, err := xhsEvalString(ctx, conn, fmt.Sprintf(xhsActivitySelectedExpr, xhsJSString(name))); err == nil && strings.TrimSpace(value) == "1" {
		return nil
	}
	clickExpr := fmt.Sprintf(xhsClickActivityExpr, xhsJSString(name))
	if value, err := xhsPollEval(ctx, conn, clickExpr, xhsApplyActivityTimeout); err != nil || strings.TrimSpace(value) != "1" {
		return errors.New("创作页当前没有这个活动的「关联活动」入口（通常只展示前 2 个），请在窗口里手动确认")
	}
	if selected, _ := xhsPollEval(ctx, conn, fmt.Sprintf(xhsActivitySelectedExpr, xhsJSString(name)), 5*time.Second); strings.TrimSpace(selected) == "1" {
		return nil
	}
	return errors.New("已点击活动，但页面没有显示为已关联")
}

// ─── 轮询 ──────────────────────────────────────────────────────────────────

// xhsPollEval 反复执行一段返回字符串的 JS，直到结果非空或超时。
// 空串表示「控件还没出现」，由调用方区分「还没出现」和「明确没有」。
func xhsPollEval(ctx context.Context, conn PlatformConn, expr string, timeout time.Duration) (string, error) {
	deadline := time.Now().Add(timeout)
	for {
		if value, err := xhsEvalString(ctx, conn, expr); err == nil && strings.TrimSpace(value) != "" {
			return value, nil
		}
		if time.Now().After(deadline) {
			return "", fmt.Errorf("等待页面控件超时（%s 没出现）", humanDuration(timeout))
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(xhsApplyPollInterval):
		}
	}
}

func humanDuration(d time.Duration) string {
	if d < time.Second {
		return d.String()
	}
	return fmt.Sprintf("%d 秒", int(d/time.Second))
}
