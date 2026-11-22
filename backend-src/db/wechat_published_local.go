package db

import "gorm.io/gorm"

// WechatPublishedArticleRecord 是从公众号后台拉回来的「已发表」文章缓存（只存索引记录，不存正文）。
type WechatPublishedArticleRecord struct {
	ID          string `gorm:"column:id;type:text;primaryKey"`
	AccountID   string `gorm:"column:accountId;type:text;not null;index"`
	AppMsgID    int64  `gorm:"column:appMsgId;not null"`
	Title       string `gorm:"column:title;type:text;not null"`
	Link        string `gorm:"column:link;type:text;not null"`
	Cover       string `gorm:"column:cover;type:text"`
	PublishedAt int64  `gorm:"column:publishedAt;not null;index"`
	FetchedAt   int64  `gorm:"column:fetchedAt;not null"`
}

func (WechatPublishedArticleRecord) TableName() string { return "WechatPublishedArticle" }

func MigrateWechatPublishedArticles(database *gorm.DB) error {
	return database.AutoMigrate(&WechatPublishedArticleRecord{})
}

// ReplaceWechatPublishedArticles 用一次拉取结果整体替换该账号的缓存（先删后插，放在同一事务里）。
func ReplaceWechatPublishedArticles(database *gorm.DB, accountID string, records []WechatPublishedArticleRecord) error {
	return database.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("accountId = ?", accountID).Delete(&WechatPublishedArticleRecord{}).Error; err != nil {
			return err
		}
		if len(records) == 0 {
			return nil
		}
		return tx.CreateInBatches(records, 100).Error
	})
}

func ListWechatPublishedArticleRecords(database *gorm.DB, accountID string) ([]WechatPublishedArticleRecord, error) {
	var out []WechatPublishedArticleRecord
	err := database.Where("accountId = ?", accountID).Order("publishedAt DESC").Find(&out).Error
	return out, err
}
