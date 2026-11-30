package local_library

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

func (s *store) geocodedLocation(ctx context.Context, latitude, longitude float64, language string) (*GeocodedLocation, error) {
	var location GeocodedLocation
	err := s.db.QueryRowContext(ctx, `SELECT formatted, result_type, distance,
        country, country_code, state, county, city, district, suburb, street, house_number, postcode,
        attribution, attribution_url FROM geocoded_locations
        WHERE latitude=? AND longitude=? AND language=?`, latitude, longitude, language).Scan(
		&location.Formatted, &location.ResultType, &location.Distance, &location.Country, &location.CountryCode,
		&location.State, &location.County, &location.City, &location.District, &location.Suburb,
		&location.Street, &location.HouseNumber, &location.Postcode, &location.Datasource.Attribution, &location.Datasource.URL)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &location, nil
}

func (s *store) saveGeocodedLocation(ctx context.Context, latitude, longitude float64, language string, location *GeocodedLocation) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO geocoded_locations (
        latitude, longitude, language, formatted, result_type, distance,
        country, country_code, state, county, city, district, suburb, street, house_number, postcode,
        attribution, attribution_url, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		latitude, longitude, language, location.Formatted, location.ResultType, location.Distance,
		location.Country, location.CountryCode, location.State, location.County, location.City,
		location.District, location.Suburb, location.Street, location.HouseNumber, location.Postcode,
		location.Datasource.Attribution, location.Datasource.URL, time.Now().UTC().Unix())
	return err
}

type missingLocation struct {
	Latitude, Longitude float64
	Photos              int64
}

func (s *store) missingLocations(ctx context.Context, language string) ([]missingLocation, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT e.latitude, e.longitude, COUNT(*)
        FROM assets a JOIN exif e ON e.asset_id=a.id
        WHERE a.availability='active' AND `+imageExtensionPredicate("a.extension")+`
        AND e.latitude BETWEEN -90 AND 90 AND e.longitude BETWEEN -180 AND 180
        AND NOT EXISTS (SELECT 1 FROM geocoded_locations g
            WHERE g.latitude=e.latitude AND g.longitude=e.longitude AND g.language=?)
        GROUP BY e.latitude, e.longitude ORDER BY e.latitude, e.longitude`, language)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []missingLocation
	for rows.Next() {
		var point missingLocation
		if err := rows.Scan(&point.Latitude, &point.Longitude, &point.Photos); err != nil {
			return nil, err
		}
		result = append(result, point)
	}
	return result, rows.Err()
}
