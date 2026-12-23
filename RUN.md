# How To Run

## GRAR API KEY
Set `GRAR_API_KEY` in a `.env` file next to `docker-compose.yml` in `ldio`.

## LDIO

1. `bash ldio/build-ldio-image.sh`
2. `sudo docker compose -f ldio/docker-compose.yml up -d`
3. `sudo docker compose -f ldio/docker-compose.yml logs -f ldio`

## LDES Client

1. `npx ldes-client --follow http://localhost:8080/adres-versions/paged` (`localhost`, not `127.0.0.1`: the IRIs in the
   stream use that host name)

# Available feeds

## Feed A: changes

- http://localhost:8080/adres-events/paged?pageNumber=1
- http://localhost:8080/gemeente-events/paged?pageNumber=1
- http://localhost:8080/straatnaam-events/paged?pageNumber=1
- http://localhost:8080/postinfo-events/paged?pageNumber=1
- http://localhost:8080/perceel-events/paged?pageNumber=1
- http://localhost:8080/gebouw-events/paged?pageNumber=1
- http://localhost:8080/gebouweenheid-events/paged?pageNumber=1

## Feed B: versioned objects

- http://localhost:8080/adres-versions/paged?pageNumber=1
- http://localhost:8080/gemeente-versions/paged?pageNumber=1
- http://localhost:8080/straatnaam-versions/paged?pageNumber=1
- http://localhost:8080/postinfo-versions/paged?pageNumber=1
- http://localhost:8080/perceel-versions/paged?pageNumber=1
- http://localhost:8080/gebouw-versions/paged?pageNumber=1
- http://localhost:8080/gebouweenheid-versions/paged?pageNumber=1

# Shutdown

`sudo docker compose -f ldio/docker-compose.yml down -v`
