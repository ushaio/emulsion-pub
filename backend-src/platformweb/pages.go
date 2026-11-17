package platformweb

// Page 是主窗口内的网页页签；AccountKey 指向账号根实例，Key 指向具体页签。
type Page struct {
	Key        string `json:"key"`
	AccountKey string `json:"accountKey"`
	ParentKey  string `json:"parentKey,omitempty"`
	Title      string `json:"title"`
	URL        string `json:"url"`
	Ready      bool   `json:"ready"`
}

type PageEvent struct {
	Kind    string `json:"kind"`
	Key     string `json:"key"`
	Message string `json:"message,omitempty"`
}

// SetPageEvents 在 UI 线程配置通知与异步派发。通知只携带状态，不携带 cookie。
var pageEventHandler func(PageEvent)
var pageDispatch func(func())

func SetPageEvents(handler func(PageEvent), dispatch func(func())) {
	pageEventHandler = handler
	pageDispatch = dispatch
}

func emitPageEvent(event PageEvent) {
	if pageEventHandler != nil {
		pageEventHandler(event)
	}
}
