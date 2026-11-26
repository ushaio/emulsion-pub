package db

import (
	"time"

	"gorm.io/datatypes"
)

// ─── User ────────────────────────────────────────────

type User struct {
	ID            string    `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Username      string    `gorm:"type:text;uniqueIndex" json:"username"`
	Password      *string   `gorm:"type:text" json:"password,omitempty"`
	OAuthProvider *string   `gorm:"type:text" json:"oauthProvider,omitempty"`
	OAuthID       *string   `gorm:"type:text" json:"oauthId,omitempty"`
	OAuthUsername *string   `gorm:"type:text" json:"oauthUsername,omitempty"`
	AvatarURL     *string   `gorm:"type:text" json:"avatarUrl,omitempty"`
	TrustLevel    *int      `json:"trustLevel,omitempty"`
	IsAdmin       bool      `gorm:"default:false" json:"isAdmin"`
	CreatedAt     time.Time `gorm:"autoCreateTime" json:"createdAt"`
	UpdatedAt     time.Time `gorm:"autoUpdateTime" json:"updatedAt"`
}

func (User) TableName() string { return "User" }

// ─── Camera ──────────────────────────────────────────

type Camera struct {
	ID        string    `gorm:"type:text;primaryKey" json:"id"`
	Name      string    `gorm:"type:text" json:"name"`
	CreatedAt time.Time `gorm:"autoCreateTime" json:"createdAt"`
}

func (Camera) TableName() string { return "Camera" }

// ─── Lens ────────────────────────────────────────────

type Lens struct {
	ID        string    `gorm:"type:text;primaryKey" json:"id"`
	Name      string    `gorm:"type:text" json:"name"`
	CreatedAt time.Time `gorm:"autoCreateTime" json:"createdAt"`
}

func (Lens) TableName() string { return "Lens" }

// ─── Photo ───────────────────────────────────────────

type Photo struct {
	ID                  string     `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Title               string     `gorm:"type:text" json:"title"`
	OriginFlag          string     `gorm:"column:originFlag;type:text;default:web" json:"originFlag"`
	StorageProvider     string     `gorm:"column:storageProvider;type:text;default:local" json:"storageProvider"`
	StorageRuntime      string     `gorm:"column:storageRuntime;type:text;default:web" json:"storageRuntime"`
	StoragePluginID     *string    `gorm:"column:storagePluginId;type:text" json:"storagePluginId,omitempty"`
	StorageSourceID     *string    `gorm:"column:storageSourceId;type:text" json:"storageSourceId,omitempty"`
	Path                *string    `gorm:"column:path;type:text" json:"path,omitempty"`
	ThumbPath           *string    `gorm:"column:thumbPath;type:text" json:"thumbPath,omitempty"`
	StorageURLType      string     `gorm:"column:storageUrlType;type:text;default:public" json:"storageUrlType"`
	StorageURLExpiresAt *time.Time `gorm:"column:storageUrlExpiresAt" json:"storageUrlExpiresAt,omitempty"`
	Width               int        `json:"width"`
	Height              int        `json:"height"`
	Size                *int64     `json:"size,omitempty"`
	IsFeatured          bool       `gorm:"column:isFeatured;default:false" json:"isFeatured"`
	ShowFlag            bool       `gorm:"column:showFlag;default:true" json:"showFlag"`
	DominantColors      *string    `gorm:"column:dominantColors;type:text" json:"dominantColors,omitempty"`
	FileHash            *string    `gorm:"column:fileHash;type:text" json:"fileHash,omitempty"`
	CreatedAt           time.Time  `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`

	// 设备外键
	CameraID *string `gorm:"column:cameraId;type:text" json:"cameraId,omitempty"`
	LensID   *string `gorm:"column:lensId;type:text" json:"lensId,omitempty"`

	// EXIF 信息
	CameraMake   *string    `gorm:"column:cameraMake;type:text" json:"cameraMake,omitempty"`
	CameraModel  *string    `gorm:"column:cameraModel;type:text" json:"cameraModel,omitempty"`
	LensModel    *string    `gorm:"column:lensModel;type:text" json:"lensModel,omitempty"`
	FocalLength  *string    `gorm:"column:focalLength;type:text" json:"focalLength,omitempty"`
	Aperture     *string    `gorm:"type:text" json:"aperture,omitempty"`
	ShutterSpeed *string    `gorm:"column:shutterSpeed;type:text" json:"shutterSpeed,omitempty"`
	ISO          *int       `json:"iso,omitempty"`
	TakenAt      *time.Time `gorm:"column:takenAt" json:"takenAt,omitempty"`
	Orientation  *int       `json:"orientation,omitempty"`
	Software     *string    `gorm:"type:text" json:"software,omitempty"`
	ExifRaw      *string    `gorm:"column:exifRaw;type:text" json:"exifRaw,omitempty"`
	GPS          *string    `gorm:"type:text" json:"gps,omitempty"` // JSON string

	// 关联
	Camera    *Camera    `gorm:"foreignKey:CameraID" json:"camera,omitempty"`
	Lens      *Lens      `gorm:"foreignKey:LensID" json:"lens,omitempty"`
	Tags      []Tag      `gorm:"many2many:PhotoTags" json:"tags,omitempty"`
	Albums    []Album    `gorm:"many2many:AlbumPhotos" json:"albums,omitempty"`
	Stories   []Story    `gorm:"many2many:PhotoStories" json:"stories,omitempty"`
	FilmPhoto *FilmPhoto `json:"filmPhoto,omitempty"`
	Comments  []Comment  `json:"comments,omitempty"`
}

func (Photo) TableName() string { return "Photo" }

// ─── FilmRoll ────────────────────────────────────────

type FilmRoll struct {
	ID         string     `gorm:"type:text;primaryKey" json:"id"`
	Name       string     `gorm:"type:text" json:"name"`
	Brand      string     `gorm:"type:text" json:"brand"`
	Format     string     `gorm:"type:text;default:135" json:"format"`
	ISO        int        `json:"iso"`
	FrameCount int        `json:"frameCount"`
	Notes      *string    `gorm:"type:text" json:"notes,omitempty"`
	ShootDate  *time.Time `json:"shootDate,omitempty"`
	EndDate    *time.Time `json:"endDate,omitempty"`
	CreatedAt  time.Time  `gorm:"autoCreateTime" json:"createdAt"`
	UpdatedAt  time.Time  `gorm:"autoUpdateTime" json:"updatedAt"`

	FilmPhotos []FilmPhoto `json:"filmPhotos,omitempty"`
}

func (FilmRoll) TableName() string { return "FilmRoll" }

// ─── FilmPhoto ───────────────────────────────────────

type FilmPhoto struct {
	ID          string    `gorm:"type:text;primaryKey" json:"id"`
	FilmRollID  string    `gorm:"type:text" json:"filmRollId"`
	PhotoID     string    `gorm:"type:text;uniqueIndex" json:"photoId"`
	FrameNumber int       `json:"frameNumber"`
	CreatedAt   time.Time `gorm:"autoCreateTime" json:"createdAt"`

	FilmRoll FilmRoll `gorm:"foreignKey:FilmRollID" json:"filmRoll,omitempty"`
	Photo    Photo    `gorm:"foreignKey:PhotoID" json:"photo,omitempty"`
}

func (FilmPhoto) TableName() string { return "FilmPhoto" }

// ─── Album ───────────────────────────────────────────

type Album struct {
	ID          string    `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Name        string    `gorm:"type:text" json:"name"`
	Description *string   `gorm:"type:text" json:"description,omitempty"`
	CoverURL    *string   `gorm:"column:coverUrl;type:text" json:"coverUrl,omitempty"`
	IsPublished bool      `gorm:"column:isPublished;default:false" json:"isPublished"`
	SortOrder   int       `gorm:"column:sortOrder;default:0" json:"sortOrder"`
	CreatedAt   time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt   time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`

	Photos []Photo `gorm:"many2many:AlbumPhotos" json:"photos,omitempty"`
}

func (Album) TableName() string { return "Album" }

// ─── Tag ─────────────────────────────────────────────

type Tag struct {
	ID     string  `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Name   string  `gorm:"type:text;uniqueIndex" json:"name"`
	Photos []Photo `gorm:"many2many:PhotoTags" json:"photos,omitempty"`
}

func (Tag) TableName() string { return "Tag" }

// ─── Setting ─────────────────────────────────────────

type Setting struct {
	ID    string `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Key   string `gorm:"type:text;uniqueIndex" json:"key"`
	Value string `gorm:"type:text" json:"value"`
}

func (Setting) TableName() string { return "Setting" }

// ─── StorageSource ───────────────────────────────────

type StorageSource struct {
	ID           string    `gorm:"type:text;primaryKey" json:"id"`
	Name         string    `gorm:"type:text" json:"name"`
	Type         string    `gorm:"type:text" json:"type"` // local, github, s3
	AccessKey    *string   `gorm:"type:text" json:"accessKey,omitempty"`
	SecretKey    *string   `gorm:"type:text" json:"secretKey,omitempty"`
	Bucket       *string   `gorm:"type:text" json:"bucket,omitempty"`
	Region       *string   `gorm:"type:text" json:"region,omitempty"`
	Endpoint     *string   `gorm:"type:text" json:"endpoint,omitempty"`
	PublicURL    *string   `gorm:"type:text" json:"publicUrl,omitempty"`
	BasePath     *string   `gorm:"type:text" json:"basePath,omitempty"`
	Branch       *string   `gorm:"type:text" json:"branch,omitempty"`
	AccessMethod *string   `gorm:"type:text" json:"accessMethod,omitempty"`
	CreatedAt    time.Time `gorm:"autoCreateTime" json:"createdAt"`
	UpdatedAt    time.Time `gorm:"autoUpdateTime" json:"updatedAt"`
}

func (StorageSource) TableName() string { return "StorageSource" }

// ─── Story ───────────────────────────────────────────

type Story struct {
	ID           string    `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Title        string    `gorm:"type:text" json:"title"`
	EditorType   string    `gorm:"column:editorType;type:text;default:tiptap" json:"editorType"`
	CoverPhotoID *string   `gorm:"column:coverPhotoId;type:text" json:"coverPhotoId,omitempty"`
	CoverCrop    *string   `gorm:"column:coverCrop;type:text" json:"coverCrop,omitempty"` // JSON string
	IsPublished  bool      `gorm:"column:isPublished;default:false" json:"isPublished"`
	StoryDate    time.Time `gorm:"column:storyDate;autoCreateTime" json:"storyDate"`
	CreatedAt    time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt    time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`

	Photos   []Photo        `gorm:"many2many:PhotoStories" json:"photos,omitempty"`
	Contents []StoryContent `gorm:"foreignKey:StoryID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"contents,omitempty"`
}

func (Story) TableName() string { return "Story" }

type StoryContent struct {
	ID                string    `gorm:"type:text;primaryKey" json:"id"`
	StoryID           string    `gorm:"column:storyId;type:text;not null;uniqueIndex:StoryContent_storyId_editorType_key" json:"storyId"`
	EditorType        string    `gorm:"column:editorType;type:text;not null;uniqueIndex:StoryContent_storyId_editorType_key" json:"editorType"`
	TiptapContent     string    `gorm:"column:tiptapContent;type:text;not null;default:''" json:"tiptapContent"`
	TiptapContentJSON *string   `gorm:"column:tiptapContentJson;type:jsonb" json:"tiptapContentJson,omitempty"`
	MilkContent       *string   `gorm:"column:milk_content;type:text" json:"milkContent,omitempty"`
	CreatedAt         time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt         time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`
}

func (StoryContent) TableName() string { return "StoryContent" }

// ─── Comment ─────────────────────────────────────────

type Comment struct {
	ID        string    `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	PhotoID   string    `gorm:"type:text" json:"photoId"`
	Author    string    `gorm:"type:text" json:"author"`
	Email     *string   `gorm:"type:text" json:"email,omitempty"`
	AvatarURL *string   `gorm:"type:text" json:"avatarUrl,omitempty"`
	Content   string    `gorm:"type:text" json:"content"`
	Status    string    `gorm:"type:text;default:pending" json:"status"` // pending, approved, rejected
	IP        *string   `gorm:"type:text" json:"ip,omitempty"`
	CreatedAt time.Time `gorm:"autoCreateTime" json:"createdAt"`
	UpdatedAt time.Time `gorm:"autoUpdateTime" json:"updatedAt"`

	Photo Photo `gorm:"foreignKey:PhotoID" json:"photo,omitempty"`
}

func (Comment) TableName() string { return "Comment" }

// ─── Blog ────────────────────────────────────────────

type Blog struct {
	ID          string    `gorm:"type:uuid;default:gen_random_uuid();primaryKey" json:"id"`
	Title       string    `gorm:"type:text" json:"title"`
	EditorType  string    `gorm:"column:editorType;type:text;default:tiptap" json:"editorType"`
	Category    string    `gorm:"type:text;default:未分类" json:"category"`
	Tags        string    `gorm:"type:text;default:" json:"tags"`
	IsPublished bool      `gorm:"column:isPublished;default:false" json:"isPublished"`
	CreatedAt   time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt   time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`

	Contents []BlogContent `gorm:"foreignKey:BlogID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"contents,omitempty"`
}

func (Blog) TableName() string { return "Blog" }

type BlogContent struct {
	ID                string    `gorm:"type:text;primaryKey" json:"id"`
	BlogID            string    `gorm:"column:blogId;type:text;not null;uniqueIndex:BlogContent_blogId_editorType_key" json:"blogId"`
	EditorType        string    `gorm:"column:editorType;type:text;not null;uniqueIndex:BlogContent_blogId_editorType_key" json:"editorType"`
	TiptapContent     string    `gorm:"column:tiptapContent;type:text;not null;default:''" json:"tiptapContent"`
	TiptapContentJSON *string   `gorm:"column:tiptapContentJson;type:jsonb" json:"tiptapContentJson,omitempty"`
	MilkContent       *string   `gorm:"column:milk_content;type:text" json:"milkContent,omitempty"`
	CreatedAt         time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt         time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`
}

func (BlogContent) TableName() string { return "BlogContent" }

// ─── FriendLink ──────────────────────────────────────

type FriendLink struct {
	ID          string    `gorm:"type:text;primaryKey" json:"id"`
	Name        string    `gorm:"type:text" json:"name"`
	URL         string    `gorm:"type:text" json:"url"`
	Description *string   `gorm:"type:text" json:"description,omitempty"`
	Avatar      *string   `gorm:"type:text" json:"avatar,omitempty"`
	Featured    bool      `gorm:"default:false" json:"featured"`
	SortOrder   int       `gorm:"default:0" json:"sortOrder"`
	IsActive    bool      `gorm:"default:true" json:"isActive"`
	CreatedAt   time.Time `gorm:"autoCreateTime" json:"createdAt"`
	UpdatedAt   time.Time `gorm:"autoUpdateTime" json:"updatedAt"`
}

func (FriendLink) TableName() string { return "FriendLink" }

// ─── AiConversation ──────────────────────────────────

type AiConversation struct {
	ID      string  `gorm:"column:id;type:text;primaryKey" json:"id"`
	UserID  *string `gorm:"column:userId;type:text" json:"userId,omitempty"`
	ScopeID string  `gorm:"column:scopeId;type:text" json:"scopeId"`
	// Workspace 是用户可见的「工作区」归属（见 services.AiWorkspaceLibrary / AiWorkspaceArticle），
	// 空串表示未分组。它与 ScopeID 正交：ScopeID 是应用级的界面来源（悬浮球 / zine / AI 对话页），
	// Workspace 说的是这条对话挂在哪个工作区下、那一轮 Agent 在哪个目录里跑。
	Workspace string `gorm:"column:workspace;type:text;default:''" json:"workspace"`
	// WorkspaceTarget 是工作区里的具体落点——用户说的「工作区变成实质性的概念」
	// 就落在这一列：资源库记文件夹的相对路径（空串＝资源库根目录），文章区记文章
	// key（空串＝整个文章区）。存相对标识而不是绝对路径：资源库根目录本身可配置，
	// 把绝对路径写死在对话上，用户一改库根，这些对话就指向一个不存在的地方。
	WorkspaceTarget string  `gorm:"column:workspaceTarget;type:text;default:''" json:"workspaceTarget"`
	Title           *string `gorm:"column:title;type:text" json:"title,omitempty"`
	Summary         *string `gorm:"column:summary;type:text" json:"summary,omitempty"`
	LastModel       *string `gorm:"column:lastModel;type:text" json:"lastModel,omitempty"`
	SystemPrompt    *string `gorm:"column:systemPrompt;type:text" json:"systemPrompt,omitempty"`
	// AgentKind 是这条对话用的运行时种类（moagent / mastra / claude-code /
	// codex / opencode），空串＝未记录。它回答的是「这条对话是谁跑的」，与具体
	// 配置项 id 无关：同一个后端下换一位 Agent 角色，这里仍然是同一个值。DSH
	// 下线前写入的 "dsh" 仍可能留在老行里，只作展示，不影响每轮的后端选择。
	AgentKind string `gorm:"column:agentKind;type:text;default:''" json:"agentKind,omitempty"`
	// Fork 血缘：这条对话是从哪条对话的哪条消息分叉出来的。
	//
	// 分叉走复制语义——源对话到分叉点为止的消息被整段复制进新对话，之后两边各自
	// 生长。所以这三列记的是「出处」，不是树上的父节点：拼上下文时不读它们（分支
	// 自带完整历史，父对话删了也照样能聊），只有倒退溯源与并列分支的展示会读。
	ForkedFromConversationID string `gorm:"column:forkedFromConversationId;type:text;default:'';index:idx_ai_conversation_fork,priority:1" json:"forkedFromConversationId,omitempty"`
	// ForkedFromMessageID 是源对话里最后一条被复制的消息，也就是分叉点。回溯时用它
	// 把父对话打开到那一行；源消息被删掉时只退化成一个不可点的出处。
	ForkedFromMessageID string `gorm:"column:forkedFromMessageId;type:text;default:'';index:idx_ai_conversation_fork,priority:2" json:"forkedFromMessageId,omitempty"`
	// ForkedFromTitle 是分叉当时的源标题快照：父对话还在就显示它的实时标题，父对话
	// 被删了这条快照仍能让「从 XX 分支」读得通。写入后不再改动。
	ForkedFromTitle string    `gorm:"column:forkedFromTitle;type:text;default:''" json:"forkedFromTitle,omitempty"`
	CreatedAt       time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt       time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`

	Messages []AiMessage `gorm:"foreignKey:ConversationID" json:"messages,omitempty"`
}

func (AiConversation) TableName() string { return "AiConversation" }

// ─── AiMessage ───────────────────────────────────────

type AiMessage struct {
	ID             string         `gorm:"column:id;type:text;primaryKey" json:"id"`
	ConversationID string         `gorm:"column:conversationId;type:text" json:"conversationId"`
	Role           string         `gorm:"column:role;type:text" json:"role"`
	Content        string         `gorm:"column:content;type:text" json:"content"`
	Status         string         `gorm:"column:status;type:text;default:completed" json:"status"`
	Model          *string        `gorm:"column:model;type:text" json:"model,omitempty"`
	Action         *string        `gorm:"column:action;type:text" json:"action,omitempty"`
	Metadata       datatypes.JSON `gorm:"column:metadata;type:jsonb" json:"metadata,omitempty"`
	Error          *string        `gorm:"column:error;type:text" json:"error,omitempty"`
	CreatedAt      time.Time      `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`

	Conversation AiConversation `gorm:"foreignKey:ConversationID" json:"conversation,omitempty"`
}

func (AiMessage) TableName() string { return "AiMessage" }

// AiInputImage keeps user-supplied images in the same local SQLite profile as
// the conversation that references them. Keeping the bytes here avoids
// dangling files when a conversation is moved or restored.
type AiInputImage struct {
	ID             string    `gorm:"column:id;type:text;primaryKey" json:"id"`
	ConversationID string    `gorm:"column:conversationId;type:text;index" json:"conversationId"`
	MimeType       string    `gorm:"column:mimeType;type:text" json:"mimeType"`
	Data           []byte    `gorm:"column:data;type:blob" json:"-"`
	CreatedAt      time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
}

func (AiInputImage) TableName() string { return "AiInputImage" }

// ─── AiLibraryItem ───────────────────────────────────

// AiLibraryItem 是「AI 资源库」里的一条素材：对话里生成的图片在助手消息落地时自动收进来，
// 选中的文字由用户在 AI 对话页手动剪藏进来。
//
// 它只记引用与身份，不复制字节：图片留回环 URL（/ai/input-image/<id>，读的时候按当前进程
// 的端口改写），文本留正文。Workspace / WorkspaceTarget / ConversationID 记的是**收集当时**
// 的归属——素材不会因为对话后来换了工作区而跟着漂，右栏「按工作区归类」分组的就是这一列。
type AiLibraryItem struct {
	ID              string    `gorm:"column:id;type:text;primaryKey" json:"id"`
	ScopeID         string    `gorm:"column:scopeId;type:text;index" json:"scopeId"`
	Workspace       string    `gorm:"column:workspace;type:text;default:''" json:"workspace"`
	WorkspaceTarget string    `gorm:"column:workspaceTarget;type:text;default:''" json:"workspaceTarget"`
	ConversationID  string    `gorm:"column:conversationId;type:text;default:''" json:"conversationId"`
	MessageID       string    `gorm:"column:messageId;type:text;default:''" json:"messageId"`
	Kind            string    `gorm:"column:kind;type:text" json:"kind"`
	Title           string    `gorm:"column:title;type:text;default:''" json:"title"`
	Text            string    `gorm:"column:text;type:text;default:''" json:"text"`
	URL             string    `gorm:"column:url;type:text;default:''" json:"url"`
	Source          string    `gorm:"column:source;type:text;default:''" json:"source"`
	Pinned          bool      `gorm:"column:pinned;type:boolean;default:false" json:"pinned"`
	CreatedAt       time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
}

func (AiLibraryItem) TableName() string { return "AiLibraryItem" }

// ─── OpsRun / OpsItem ────────────────────────────────

// OpsRun 是一次运营任务：一次采集 + 一次分析 + 一次蒸馏的完整记录。
//
// 为什么落在本地 SQLite 而不是云端：关键词与画像带着账号视角，是「我打算写什么」
// 的草稿意图，没有跨设备同步的必要；而回看历史任务、复用上次的关键词与画像是
// 纯本地行为，走一次网络反而更慢更容易失败。表在 editor-ai.db 里——它已经是
// 「跟 AI 相关的本地数据」的归口，再开一个库只会多一份要备份的文件。
type OpsRun struct {
	ID       string         `gorm:"column:id;type:text;primaryKey" json:"id"`
	Title    string         `gorm:"column:title;type:text" json:"title"`
	Keywords datatypes.JSON `gorm:"column:keywords;type:jsonb" json:"keywords"`
	Profile  string         `gorm:"column:profile;type:text" json:"profile"`
	// DerivedProfile 是服务端归纳出的账号画像（identity/topics/audience/queries），
	// 原样留档：它是「这次为什么给我这几条」的唯一解释，重算拿不回来。
	DerivedProfile datatypes.JSON `gorm:"column:derivedProfile;type:jsonb" json:"derivedProfile,omitempty"`
	Degraded       datatypes.JSON `gorm:"column:degraded;type:jsonb" json:"degraded,omitempty"`
	RequestID      string         `gorm:"column:requestId;type:text" json:"requestId,omitempty"`
	// Brief 是蒸馏产出的选题简报（结构化 JSON）。失败时写入 {"error": "..."}，
	// 这样历史列表里能看出「这次跑到蒸馏挂了」，而不是显示成一条空白任务。
	Brief      datatypes.JSON `gorm:"column:brief;type:jsonb" json:"brief,omitempty"`
	BriefModel string         `gorm:"column:briefModel;type:text" json:"briefModel,omitempty"`
	// Draft 标记这是一份「还没归档的现场」：采了一批还没点分析，或者手动加了一条
	// 还没分析。这种数据在界面上是「正在做的那批」，在历史列表里不该出现。
	// 一旦点了分析，同一条记录原地转成归档（draft 置 false），不搬表、不换 id。
	//
	// 为什么复用这张表而不是另开一张草稿表：草稿转归档本来就是「同一件事往前走一步」，
	// 两张表意味着归档时要把条目逐条搬过去，搬到一半失败就多出一份半截数据，
	// 而「这条到底算草稿还是算历史」会变成需要看两张表才能回答的问题。
	Draft bool `gorm:"column:draft" json:"draft"`
	// DraftMeta 装现场里那些只服务于「原样恢复界面」的字段（关键词原文、条数、
	// 提示语、执行模型、上游用量）。它们不需要被查询或排序，逐项开列只会让这张表
	// 越来越像一张万能表；而恢复界面本来就要求一次性全读回来，打包成 JSON 更省事。
	DraftMeta datatypes.JSON `gorm:"column:draftMeta;type:jsonb" json:"draftMeta,omitempty"`
	CreatedAt time.Time      `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt time.Time      `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`
}

func (OpsRun) TableName() string { return "OpsRun" }

// OpsItem 是某次任务里的一条热点，连同它的分析结论。
//
// 分析结论（Worth / Angle / Heat）单独成列而不是塞进 DecisionRaw：这三项是界面
// 排序与筛选真正要用的，塞进 JSON 就只能全量取回再在内存里排。DecisionRaw 保留
// 上游原始 answers，概率改一位都会让阈值失去意义，但没人会去查它。
type OpsItem struct {
	ID          string         `gorm:"column:id;type:text;primaryKey" json:"id"`
	RunID       string         `gorm:"column:runId;type:text;index" json:"runId"`
	Position    int            `gorm:"column:position" json:"position"`
	Title       string         `gorm:"column:title;type:text" json:"title"`
	Summary     string         `gorm:"column:summary;type:text" json:"summary"`
	URL         string         `gorm:"column:url;type:text" json:"url"`
	Platform    string         `gorm:"column:platform;type:text" json:"platform"`
	PublishedAt *string        `gorm:"column:publishedAt;type:text" json:"publishedAt,omitempty"`
	Score       float64        `gorm:"column:score" json:"score"`
	Signals     datatypes.JSON `gorm:"column:signals;type:jsonb" json:"signals,omitempty"`
	// 三项分析结论，nil 表示这次没做分析或该题没拿到有效答案。
	Worth       *float64       `gorm:"column:worth" json:"worth,omitempty"`
	Angle       *string        `gorm:"column:angle;type:text" json:"angle,omitempty"`
	Heat        *float64       `gorm:"column:heat" json:"heat,omitempty"`
	Selected    bool           `gorm:"column:selected" json:"selected"`
	DecisionRaw datatypes.JSON `gorm:"column:decisionRaw;type:jsonb" json:"decisionRaw,omitempty"`
	CreatedAt   time.Time      `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
}

func (OpsItem) TableName() string { return "OpsItem" }

// OpsPlan 是「内容日历」上的一条排期：某个选题打算在哪一天发。
//
// 为什么不给 OpsItem 加一列日期：同一条素材可能分平台发两次，也可能先排了又挪到
// 下周。排期是独立的一次安排，有自己的 id、备注与完成态；挂在条目上就只能存一个
// 日期，改期等于覆盖掉上一次的安排，也留不下「原本排在哪天」。
//
// 这里只存「哪天发」这件事，不存写作进度：写没写、写到哪一步是选题库那边的本机
// 状态，属于「我自己的进度」，与发布时间是两件事，塞进一列迟早对不上。
type OpsPlan struct {
	ID    string `gorm:"column:id;type:text;primaryKey" json:"id"`
	RunID string `gorm:"column:runId;type:text" json:"runId,omitempty"`
	Title string `gorm:"column:title;type:text" json:"title"`
	// URL 只作「这条排期对应哪条素材」的线索，可能为空（手写的排期）。
	URL      string `gorm:"column:url;type:text" json:"url,omitempty"`
	Platform string `gorm:"column:platform;type:text" json:"platform,omitempty"`
	// PlanDate 是本地日期（YYYY-MM-DD）而不是时间戳：日历按天排，存时刻会带来
	// 时区换算，以及「同一天两条看起来时间不同」的噪音。
	//
	// 索引不写在 tag 里，统一由迁移里的 CREATE INDEX 建（与 OpsRun / OpsItem 同一做法），
	// 两处都写会生成两个名字不同、作用相同的索引。
	PlanDate  string    `gorm:"column:planDate;type:text" json:"planDate"`
	Note      string    `gorm:"column:note;type:text" json:"note,omitempty"`
	Done      bool      `gorm:"column:done" json:"done"`
	CreatedAt time.Time `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt time.Time `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`
}

func (OpsPlan) TableName() string { return "OpsPlan" }

// PersonalProfile 是「个人画像」：我是谁、写给谁看、用什么语气。
//
// 为什么存本地 SQLite 而不是云端站点设置：画像既要被设置页手工维护，也要被
// 「基于文章叙事生成」覆写，还会被运营页当成账号定位的底稿 —— 三者都在本机完成，
// 而云端 settings 需要站点会话（MO云 模式下不一定有）。它是「喂给模型的长期人设」，
// 与 `editor-ai.db` 里其它 AI 相关数据同源。
//
// 单行表（ID 固定 `default`）：桌面端只有一个使用者，多行只会多出「哪一行生效」的问题。
type PersonalProfile struct {
	ID          string `gorm:"column:id;type:text;primaryKey" json:"id"`
	DisplayName string `gorm:"column:displayName;type:text" json:"displayName"`

	// Headline 是一句话定位（「用数据讲城市商业的独立作者」），生成时最先被模型用到。
	Headline string         `gorm:"column:headline;type:text" json:"headline"`
	Audience string         `gorm:"column:audience;type:text" json:"audience"`
	Topics   datatypes.JSON `gorm:"column:topics;type:jsonb" json:"topics"`
	Tone     string         `gorm:"column:tone;type:text" json:"tone"`

	// Bio 是详细自述（Markdown），比上面几个字段更长、更自由。
	Bio string `gorm:"column:bio;type:text" json:"bio"`

	// Source 记「这份画像是怎么来的」：manual（手写/手改）或 articles（由文章生成）。
	Source string `gorm:"column:source;type:text" json:"source"`

	// SourceMeta 存生成依据：用了哪些文章、几篇、哪个模型。不存就无法回答
	// 「这份画像到底是读了什么写出来的」。
	SourceMeta datatypes.JSON `gorm:"column:sourceMeta;type:jsonb" json:"sourceMeta,omitempty"`

	// GeneratedAt 只记「最近一次由文章生成」的时间；之后手工改字段不清它，
	// 否则「上次生成」会被一次错别字修正抹掉。
	GeneratedAt *time.Time `gorm:"column:generatedAt" json:"generatedAt,omitempty"`
	CreatedAt   time.Time  `gorm:"column:createdAt;autoCreateTime" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"column:updatedAt;autoUpdateTime" json:"updatedAt"`
}

func (PersonalProfile) TableName() string { return "PersonalProfile" }
