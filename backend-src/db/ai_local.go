package db

import (
	"database/sql"
	"fmt"
	"path/filepath"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	_ "modernc.org/sqlite"

	"mo-gallery-desktop/db/migrate"
)

const localAIFileName = "editor-ai.db"

// AiDB stores desktop editor conversations independently from the configured
// PostgreSQL database. Zine and the standalone AI assistant share these tables
// and separate their histories with AiConversation.ScopeID.
var AiDB *gorm.DB

func LocalAIPath(configDir string) string {
	return localDBPath(configDir, localAIFileName)
}

func ConnectLocalAI(configDir string) error {
	if err := ensureDBDir(configDir); err != nil {
		return fmt.Errorf("create local AI database directory: %w", err)
	}

	database, err := OpenLocalAI(LocalAIPath(configDir))
	if err != nil {
		return err
	}
	AiDB = database
	return nil
}

// OpenLocalAI opens and migrates an editor AI SQLite file without replacing
// the process-wide connection. Tests use it to exercise the production schema.
func OpenLocalAI(path string) (*gorm.DB, error) {
	dsn := "file:" + filepath.ToSlash(path)
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open local AI database connection: %w", err)
	}

	database, err := gorm.Open(sqlite.Dialector{
		DriverName: "sqlite",
		DSN:        dsn,
		Conn:       sqlDB,
	}, &gorm.Config{
		Logger:                                   logger.Default.LogMode(logger.Warn),
		DisableForeignKeyConstraintWhenMigrating: true,
	})
	if err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("open local AI database: %w", err)
	}

	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)

	for _, statement := range []string{
		"PRAGMA journal_mode = WAL",
		"PRAGMA synchronous = NORMAL",
		"PRAGMA busy_timeout = 5000",
	} {
		if err := database.Exec(statement).Error; err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("configure local AI database: %w", err)
		}
	}

	if err := migrate.Run(database, localAIMigrations()); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("migrate local AI database: %w", err)
	}

	return database, nil
}

func localAIMigrations() []migrate.Migration {
	return []migrate.Migration{
		{
			Version: 1,
			Name:    "baseline",
			Up: func(tx *gorm.DB) error {
				if err := tx.AutoMigrate(&AiConversation{}, &AiMessage{}); err != nil {
					return err
				}
				for _, statement := range []string{
					`CREATE INDEX IF NOT EXISTS "idx_ai_conversation_scope_updated" ON "AiConversation" ("scopeId", "updatedAt")`,
					`CREATE INDEX IF NOT EXISTS "idx_ai_conversation_updated" ON "AiConversation" ("updatedAt")`,
					`CREATE INDEX IF NOT EXISTS "idx_ai_message_conversation_created" ON "AiMessage" ("conversationId", "createdAt")`,
					`CREATE INDEX IF NOT EXISTS "idx_ai_message_status" ON "AiMessage" ("status")`,
				} {
					if err := tx.Exec(statement).Error; err != nil {
						return err
					}
				}
				return nil
			},
		},
		{
			Version: 2,
			Name:    "input_images",
			Up: func(tx *gorm.DB) error {
				if err := tx.AutoMigrate(&AiInputImage{}); err != nil {
					return err
				}
				return tx.Exec(`CREATE INDEX IF NOT EXISTS "idx_ai_input_image_conversation" ON "AiInputImage" ("conversationId", "createdAt")`).Error
			},
		},
		{
			Version: 3,
			Name:    "ops_runs",
			Up: func(tx *gorm.DB) error {
				if err := tx.AutoMigrate(&OpsRun{}, &OpsItem{}); err != nil {
					return err
				}
				for _, statement := range []string{
					`CREATE INDEX IF NOT EXISTS "idx_ops_run_created" ON "OpsRun" ("createdAt")`,
					`CREATE INDEX IF NOT EXISTS "idx_ops_item_run_position" ON "OpsItem" ("runId", "position")`,
				} {
					if err := tx.Exec(statement).Error; err != nil {
						return err
					}
				}
				return nil
			},
		},
		{
			Version: 4,
			Name:    "ops_plans",
			Up: func(tx *gorm.DB) error {
				if err := tx.AutoMigrate(&OpsPlan{}); err != nil {
					return err
				}
				// 日历按月取数、历史列表按任务取数，两条查询各要一个索引；
				// 只有 (planDate) 一个的话，「这条任务排了哪些天」就得全表扫。
				for _, statement := range []string{
					`CREATE INDEX IF NOT EXISTS "idx_ops_plan_date" ON "OpsPlan" ("planDate")`,
					`CREATE INDEX IF NOT EXISTS "idx_ops_plan_run" ON "OpsPlan" ("runId")`,
				} {
					if err := tx.Exec(statement).Error; err != nil {
						return err
					}
				}
				return nil
			},
		},
		{
			Version: 5,
			Name:    "personal_profile",
			Up: func(tx *gorm.DB) error {
				// 单行表，不建额外索引：所有读取都是按主键取这一行。
				return tx.AutoMigrate(&PersonalProfile{})
			},
		},
		{
			Version: 6,
			Name:    "ops_run_draft",
			Up: func(tx *gorm.DB) error {
				// 只加两列，不动已有行：老任务默认 draft = 0，语义正好是「已归档」。
				if err := tx.AutoMigrate(&OpsRun{}); err != nil {
					return err
				}
				// 历史列表按「已归档」过滤，草稿读取按 draft 取。给整列建一个索引，
				// 让这两条最常走的查询不必扫全表——这张表只增不删，会长得很快。
				return tx.Exec(`CREATE INDEX IF NOT EXISTS "idx_ops_run_draft" ON "OpsRun" ("draft")`).Error
			},
		},
		{
			Version: 7,
			Name:    "conversation_workspace",
			Up: func(tx *gorm.DB) error {
				// 只加一列，不动已有行：老对话本来就没有归属，回填成空串（= 未分组）。
				// 不按 scope 猜——猜错了用户更难纠正，空着至少是诚实的。
				if err := tx.AutoMigrate(&AiConversation{}); err != nil {
					return err
				}
				// AutoMigrate 加出来的是可空列，历史行是 NULL；Go 侧 Workspace 是
				// 非指针 string，读到 NULL 会直接报错，所以这一步不能省。
				if err := tx.Exec(`UPDATE "AiConversation" SET "workspace" = '' WHERE "workspace" IS NULL`).Error; err != nil {
					return err
				}
				// 左栏每个工作区各取一段（按 scopeId + workspace 过滤），组内仍按 updatedAt 排序。
				return tx.Exec(`CREATE INDEX IF NOT EXISTS "idx_ai_conversation_scope_workspace_updated" ON "AiConversation" ("scopeId", "workspace", "updatedAt")`).Error
			},
		},
		{
			Version: 8,
			Name:    "conversation_workspace_target",
			Up: func(tx *gorm.DB) error {
				// 只加一列，不动已有行：老对话没有落点，回填成空串（＝整个工作区）。
				// 和 v7 一样，AutoMigrate 加出来的是可空列，历史行是 NULL，而 Go 侧
				// WorkspaceTarget 是非指针 string，读到 NULL 会直接报错。
				if err := tx.AutoMigrate(&AiConversation{}); err != nil {
					return err
				}
				return tx.Exec(`UPDATE "AiConversation" SET "workspaceTarget" = '' WHERE "workspaceTarget" IS NULL`).Error
			},
		},
		{
			Version: 9,
			Name:    "ai_library_item",
			Up: func(tx *gorm.DB) error {
				// 「AI 资源库」的素材表：对话生成的图片自动收，选中的文字手动剪藏。
				// 单开一张表而不是往消息上挂字段：素材要能被单独删、要能跨对话按工作区
				// 归类，这些动作都不该改到消息本身（消息是那一轮对话的忠实记录）。
				if err := tx.AutoMigrate(&AiLibraryItem{}); err != nil {
					return err
				}
				// 右栏默认只看当前工作区、可选只看图片或文本，按收集时间倒序。
				if err := tx.Exec(`CREATE INDEX IF NOT EXISTS "idx_ai_library_item_scope_workspace_kind_created" ON "AiLibraryItem" ("scopeId", "workspace", "kind", "createdAt")`).Error; err != nil {
					return err
				}
				// 同一条消息的同一张图只收一次。部分唯一索引把「URL 为空的手动文本」
				// 排除在冲突键之外，否则它们会全挤在同一个 (messageId, '') 上互相撞。
				return tx.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_ai_library_item_message_url" ON "AiLibraryItem" ("messageId", "url") WHERE "url" <> ''`).Error
			},
		},
		{
			Version: 10,
			Name:    "conversation_agent_kind",
			Up: func(tx *gorm.DB) error {
				// 只加一列，不动已有行：引入这个字段之前的对话不知道是哪种 Agent 跑的，
				// 回填成空串（＝未记录）比按默认 Agent 猜一个更诚实。
				if err := tx.AutoMigrate(&AiConversation{}); err != nil {
					return err
				}
				// 和 v7/v8 一样，AutoMigrate 加出来的是可空列，历史行是 NULL，
				// 而 Go 侧 AgentKind 是非指针 string，读到 NULL 会直接报错。
				return tx.Exec(`UPDATE "AiConversation" SET "agentKind" = '' WHERE "agentKind" IS NULL`).Error
			},
		},
		{
			Version: 11,
			Name:    "conversation_agent_kind_repair",
			Up: func(tx *gorm.DB) error {
				// 开发过程中 v10 曾以「记录 Agent 配置 id」的形态落过库（列 agentId）。
				// 迁移历史只按 version 判定，那些库会直接跳过现在的 v10 —— 这里补上真正
				// 的 agentKind 列，并清掉中途留下的 agentId 列，避免新旧两种口径并存。
				if err := tx.AutoMigrate(&AiConversation{}); err != nil {
					return err
				}
				if err := tx.Exec(`UPDATE "AiConversation" SET "agentKind" = '' WHERE "agentKind" IS NULL`).Error; err != nil {
					return err
				}
				if tx.Migrator().HasColumn(&AiConversation{}, "agentId") {
					return tx.Exec(`ALTER TABLE "AiConversation" DROP COLUMN "agentId"`).Error
				}
				return nil
			},
		},
		{
			Version: 12,
			Name:    "conversation_fork_lineage",
			Up: func(tx *gorm.DB) error {
				// 记录「从哪条对话的哪条消息分叉出来」。分叉是复制语义：源对话到分叉点
				// 为止的消息已经整段复制进新对话，这三列不参与上下文拼接，只用来回溯
				// 出处、以及在某条消息下列出它被分叉过几次。
				if err := tx.AutoMigrate(&AiConversation{}); err != nil {
					return err
				}
				// 和 v7/v8/v10 一样，AutoMigrate 加出来的是可空列，历史行是 NULL，
				// 而 Go 侧这三列是非指针 string，读到 NULL 会直接报错。
				return tx.Exec(`UPDATE "AiConversation" SET "forkedFromConversationId" = '', "forkedFromMessageId" = '', "forkedFromTitle" = '' WHERE "forkedFromConversationId" IS NULL OR "forkedFromMessageId" IS NULL OR "forkedFromTitle" IS NULL`).Error
			},
		},
	}
}

func CloseLocalAI() {
	if AiDB == nil {
		return
	}
	sqlDB, err := AiDB.DB()
	if err == nil {
		_ = sqlDB.Close()
	}
	AiDB = nil
}
