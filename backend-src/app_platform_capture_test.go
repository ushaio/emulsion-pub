package main

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"mo-gallery-desktop/platformweb"
)

func TestPlatformCaptureCanceledQueueAndLateUpdates(t *testing.T) {
	a := &App{}
	r := a.captureRuntime()
	// Occupy both slots: the canceled job must stop without browser or disk IO.
	r.semaphore <- struct{}{}
	r.semaphore <- struct{}{}
	ctx, cancel := context.WithCancel(context.Background())
	job := &platformCaptureJob{cancel: cancel, public: PlatformCaptureTask{ID: "queued", Revision: 1, State: "queued"}}
	r.jobs[job.public.ID] = job
	r.workers.Add(1)
	finished := make(chan struct{})
	go func() {
		a.runPlatformCapture(ctx, r, job, platformCapturePending{}, "")
		close(finished)
	}()
	a.CancelPlatformMediaCapture(job.public.ID)
	a.CancelPlatformMediaCapture(job.public.ID)
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("queued cancel waited for a reader slot")
	}
	snapshot, err := a.GetPlatformMediaCapture(job.public.ID)
	if err != nil || snapshot.State != "canceled" || snapshot.Revision != 2 || snapshot.Path != "" || snapshot.Bytes != 0 {
		t.Fatalf("canceled queue: %+v %v", snapshot, err)
	}
	a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) { task.State = "completed"; task.Bytes = 123 })
	late, _ := a.GetPlatformMediaCapture(job.public.ID)
	if !reflect.DeepEqual(late, snapshot) {
		t.Fatalf("late reader changed terminal snapshot: before=%+v after=%+v", snapshot, late)
	}
	if _, err = a.StartPlatformMediaCapture(PlatformCaptureInput{TargetID: job.public.ID}); !errors.Is(err, platformweb.ErrCaptureTargetExpired) {
		t.Fatalf("consumed target started a second job: %v", err)
	}
}

func TestPlatformCaptureShutdownCancelsAllJobs(t *testing.T) {
	a := &App{}
	r := a.captureRuntime()
	contexts := map[string]context.Context{}
	for _, id := range []string{"reading", "queued"} {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		contexts[id] = ctx
		r.jobs[id] = &platformCaptureJob{cancel: cancel, public: PlatformCaptureTask{ID: id, State: id}}
	}
	a.stopPlatformCapture()
	a.stopPlatformCapture()
	if !r.closing {
		t.Fatal("shutdown permits new captures")
	}
	for id, ctx := range contexts {
		if !errors.Is(ctx.Err(), context.Canceled) {
			t.Errorf("shutdown left %s active", id)
		}
	}
}
