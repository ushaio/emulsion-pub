package storage_plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

// The binary frame transport is a side channel next to JSON-RPC, not a
// replacement for it. Every frame is [4B big-endian length][1B type][payload],
// where length counts the type byte and the payload:
//
//	type 0  control frame — payload is one JSON-RPC envelope (no trailing newline)
//	type 1  data frame    — payload is [1B idLen][id][4B BE offset][raw bytes]
//
// A control frame declares the binary payload it carries with a `blob: {id,
// length}` member; the matching data frames follow immediately, in declaration
// order, on the same stream. Requests and responses each hold their own write
// lock, so ordering is guaranteed per direction. JSON-RPC semantics — ids,
// timeouts, cancellation, error objects — are unchanged by the framing, which is
// why the control plane could stay as it was.
const (
	frameTypeControl = 0x00
	frameTypeData    = 0x01

	maxFrameBytes  = 2 * 1024 * 1024
	blobChunkBytes = 1024 * 1024
	maxBlobBytes   = 4 * 1024 * 1024
	maxBlobIDBytes = 64
)

// blobRef is what a control frame declares about one binary payload.
type blobRef struct {
	ID     string `json:"id"`
	Length int    `json:"length"`
}

// pendingBlob accumulates the data frames of one declared payload and remembers
// the response that is parked until the payload is complete.
type pendingBlob struct {
	id       string
	length   int
	data     []byte
	response rpcResponse
}

// declaredBlob reads the blob declaration out of a JSON-RPC result. Blobs are
// only ever declared at the top level of the result object.
func declaredBlob(result json.RawMessage) *blobRef {
	if len(result) == 0 {
		return nil
	}
	var probe struct {
		Blob *blobRef `json:"blob"`
	}
	if err := json.Unmarshal(result, &probe); err != nil {
		return nil
	}
	if probe.Blob == nil || strings.TrimSpace(probe.Blob.ID) == "" || probe.Blob.Length <= 0 {
		return nil
	}
	return probe.Blob
}

func (r *pluginRuntime) awaitBlob(blob *blobRef, response rpcResponse) {
	if blob.Length > maxBlobBytes {
		r.failPending(fmt.Errorf("plugin blob %s exceeds %d bytes", blob.ID, maxBlobBytes))
		return
	}
	r.blobMu.Lock()
	_, exists := r.blobs[blob.ID]
	blocked := r.blocked
	if !exists && !blocked {
		r.blobs[blob.ID] = &pendingBlob{id: blob.ID, length: blob.Length, data: make([]byte, 0, blob.Length), response: response}
	}
	r.blobMu.Unlock()
	if blocked {
		return
	}
	if exists {
		r.failPending(fmt.Errorf("plugin blob id is reused: %s", blob.ID))
	}
}

func (r *pluginRuntime) readFrameLoop(reader io.Reader) {
	header := make([]byte, 5)
	for {
		if _, err := io.ReadFull(reader, header); err != nil {
			if !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
				r.failPending(fmt.Errorf("read plugin frame header: %w", err))
			}
			return
		}
		length := int(header[0])<<24 | int(header[1])<<16 | int(header[2])<<8 | int(header[3])
		if length < 1 || length > maxFrameBytes {
			r.failPending(fmt.Errorf("plugin frame length is invalid: %d", length))
			return
		}
		payload := make([]byte, length-1)
		if _, err := io.ReadFull(reader, payload); err != nil {
			r.failPending(fmt.Errorf("read plugin frame payload: %w", err))
			return
		}
		switch header[4] {
		case frameTypeControl:
			r.handleControlLine(strings.TrimSpace(string(payload)))
		case frameTypeData:
			if err := r.handleDataFrame(payload); err != nil {
				r.failPending(err)
				return
			}
		default:
			r.failPending(fmt.Errorf("plugin frame type is unknown: %d", header[4]))
			return
		}
	}
}

func (r *pluginRuntime) handleDataFrame(payload []byte) error {
	if len(payload) < 1 {
		return errors.New("plugin data frame is empty")
	}
	idLength := int(payload[0])
	if idLength == 0 || idLength > maxBlobIDBytes || len(payload) < 1+idLength+4 {
		return errors.New("plugin data frame header is invalid")
	}
	id := string(payload[1 : 1+idLength])
	offsetAt := 1 + idLength
	offset := int(payload[offsetAt])<<24 | int(payload[offsetAt+1])<<16 | int(payload[offsetAt+2])<<8 | int(payload[offsetAt+3])
	chunk := payload[offsetAt+4:]
	r.blobMu.Lock()
	if r.blocked {
		r.blobMu.Unlock()
		return nil
	}
	inbox := r.blobs[id]
	if inbox == nil {
		r.blobMu.Unlock()
		return fmt.Errorf("plugin data frame references an unknown blob: %s", id)
	}
	if offset != len(inbox.data) {
		r.blobMu.Unlock()
		return fmt.Errorf("plugin data frame for %s is out of order", id)
	}
	if len(inbox.data)+len(chunk) > inbox.length {
		r.blobMu.Unlock()
		return fmt.Errorf("plugin data frame for %s exceeds its declared length", id)
	}
	inbox.data = append(inbox.data, chunk...)
	if len(inbox.data) < inbox.length {
		r.blobMu.Unlock()
		return nil
	}
	delete(r.blobs, id)
	response := inbox.response
	response.blobs = map[string][]byte{id: inbox.data}
	r.blobMu.Unlock()
	// deliverResponse takes r.mu, so it must run outside blobMu.
	r.deliverResponse(response)
	return nil
}

// outboundBlob is one binary payload the host sends right behind the control
// frame that declares it.
type outboundBlob struct {
	ID   string
	Data []byte
}

// requestWithBlobs sends a control frame that declares blobs, then the matching
// data frames, and waits for the response. The returned map holds the binary
// payloads the response declared, keyed by id.
func (r *pluginRuntime) requestWithBlobs(ctx context.Context, method string, params any, blobs []outboundBlob, result any) (map[string][]byte, error) {
	if !r.framed {
		return nil, errors.New("binary blobs require the framed transport")
	}
	for _, blob := range blobs {
		if err := validateOutboundBlob(blob); err != nil {
			return nil, err
		}
	}
	id := r.nextID.Add(1)
	channel := make(chan rpcResponse, 1)
	r.mu.Lock()
	if r.stdin == nil {
		r.mu.Unlock()
		return nil, errors.New("storage plugin is not running")
	}
	r.responses[id] = channel
	r.mu.Unlock()
	data, err := json.Marshal(rpcRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params})
	if err != nil {
		r.removePending(id)
		return nil, err
	}
	r.writeMu.Lock()
	err = r.writeControlLocked(data)
	if err == nil {
		for _, blob := range blobs {
			if err = r.writeBlobLocked(blob); err != nil {
				break
			}
		}
	}
	r.writeMu.Unlock()
	if err != nil {
		r.removePending(id)
		return nil, err
	}
	select {
	case response := <-channel:
		if response.Error != nil {
			return nil, &rpcFailure{Method: method, Code: response.Error.Code, Message: response.Error.Message}
		}
		if result != nil && len(response.Result) > 0 {
			if err := json.Unmarshal(response.Result, result); err != nil {
				return nil, fmt.Errorf("decode storage plugin %s response: %w", method, err)
			}
		}
		return response.blobs, nil
	case <-ctx.Done():
		r.removePending(id)
		return nil, ctx.Err()
	case <-r.closed:
		r.removePending(id)
		return nil, errors.New("storage plugin exited")
	}
}

func (r *pluginRuntime) writeBlobLocked(blob outboundBlob) error {
	if len(blob.Data) == 0 {
		return nil
	}
	for offset := 0; offset < len(blob.Data); offset += blobChunkBytes {
		end := offset + blobChunkBytes
		if end > len(blob.Data) {
			end = len(blob.Data)
		}
		if err := r.writeFrameLocked(frameTypeData, encodeDataFrame(blob.ID, offset, blob.Data[offset:end])); err != nil {
			return err
		}
	}
	return nil
}

func encodeDataFrame(id string, offset int, chunk []byte) []byte {
	payload := make([]byte, 0, 1+len(id)+4+len(chunk))
	payload = append(payload, byte(len(id)))
	payload = append(payload, id...)
	payload = append(payload, byte(offset>>24), byte(offset>>16), byte(offset>>8), byte(offset))
	return append(payload, chunk...)
}

func validateOutboundBlob(blob outboundBlob) error {
	if blob.ID == "" || len(blob.ID) > maxBlobIDBytes {
		return fmt.Errorf("plugin blob id must be 1..%d bytes", maxBlobIDBytes)
	}
	for index := 0; index < len(blob.ID); index++ {
		if blob.ID[index] < 0x21 || blob.ID[index] > 0x7e {
			return fmt.Errorf("plugin blob id must be printable ASCII: %q", blob.ID)
		}
	}
	if len(blob.Data) > maxBlobBytes {
		return fmt.Errorf("plugin blob %s exceeds %d bytes", blob.ID, maxBlobBytes)
	}
	return nil
}

// writeFrameLocked writes one complete frame. The caller must hold writeMu.
func (r *pluginRuntime) writeFrameLocked(frameType byte, payload []byte) error {
	length := len(payload) + 1
	if length > maxFrameBytes {
		return fmt.Errorf("plugin frame exceeds %d bytes", maxFrameBytes)
	}
	frame := make([]byte, 5+len(payload))
	frame[0] = byte(length >> 24)
	frame[1] = byte(length >> 16)
	frame[2] = byte(length >> 8)
	frame[3] = byte(length)
	frame[4] = frameType
	copy(frame[5:], payload)
	if _, err := r.stdin.Write(frame); err != nil {
		return fmt.Errorf("write plugin frame: %w", err)
	}
	return nil
}
