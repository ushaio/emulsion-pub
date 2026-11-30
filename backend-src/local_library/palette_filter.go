package local_library

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"math"
	"strconv"

	"modernc.org/sqlite"
)

type PaletteFilter struct {
	Color     string   `json:"color"`
	Tolerance *float64 `json:"tolerance"`
}

func paletteColor(hex string) (labColor, error) {
	if len(hex) != 7 || hex[0] != '#' {
		return labColor{}, fmt.Errorf("invalid palette color: %q", hex)
	}
	rgb, err := strconv.ParseUint(hex[1:], 16, 24)
	if err != nil {
		return labColor{}, err
	}
	return srgbToLab(uint8(rgb>>16), uint8(rgb>>8), uint8(rgb)), nil
}

func (filter PaletteFilter) threshold() (float64, error) {
	if _, err := paletteColor(filter.Color); err != nil {
		return 0, err
	}
	if filter.Tolerance == nil || math.IsNaN(*filter.Tolerance) || math.IsInf(*filter.Tolerance, 0) ||
		*filter.Tolerance < 0 || *filter.Tolerance > 100 || math.Trunc(*filter.Tolerance) != *filter.Tolerance {
		return 0, fmt.Errorf("palette tolerance must be an integer between 0 and 100")
	}
	return *filter.Tolerance, nil
}

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("palette_matches", 5, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		var colors []string
		if err := json.Unmarshal([]byte(args[0].(string)), &colors); err != nil {
			return nil, err
		}
		target := labColor{args[1].(float64), args[2].(float64), args[3].(float64)}
		for _, hex := range colors {
			color, err := paletteColor(hex)
			if err == nil && color.deltaE76(target) <= args[4].(float64) {
				return int64(1), nil
			}
		}
		return int64(0), nil
	})
}
