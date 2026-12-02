package main

import (
	"errors"
	"net/http"
	"os"
)

func wechatAccountRequest(accountID string, req *http.Request) (*http.Response, error) {
	if electronCallbackBase == "" || os.Getenv("EMULSION_RPC_TOKEN") == "" {
		return nil, errors.New("公众号浏览器会话未就绪，请重新打开桌面应用")
	}
	callback, err := http.NewRequestWithContext(req.Context(), req.Method, electronCallbackBase+"/wechat-article", req.Body)
	if err != nil {
		return nil, err
	}
	callback.ContentLength = req.ContentLength
	callback.Header.Set("Authorization", "Bearer "+os.Getenv("EMULSION_RPC_TOKEN"))
	callback.Header.Set("X-Wechat-Account", accountID)
	callback.Header.Set("X-Wechat-Target", req.URL.String())
	for _, name := range []string{"Content-Type", "Accept", "X-Requested-With"} {
		if value := req.Header.Get(name); value != "" {
			callback.Header.Set(name, value)
		}
	}
	return http.DefaultClient.Do(callback)
}
